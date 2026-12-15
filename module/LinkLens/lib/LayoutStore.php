<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - shared map layouts stored as files.
 * Directory: manifest.json "config.layout_dir" (default: <module>/data).
 * The web server (php-fpm / httpd) user needs write permission on the directory.
 *
 * Files are "layout_<hash>.php": a PHP guard line, a metadata line (name, updated, updated_by, owner: the list of
 * layouts reads only these first lines) and the layout JSON. The default directory is inside the web root and
 * .htaccess is ignored by nginx, so a plain .json file could be downloaded without logging in; a direct request of
 * a .php file only runs the guard (404, no output). The JSON is written with "<" and ">" escaped, so text from a
 * layout never forms a PHP tag in the file. Files written by older versions (legacy layout_<hash>.json, guarded
 * files without the metadata line) are converted automatically.
 *
 * Access: every Zabbix user can read layouts, but entries bound to hosts the user cannot read are removed
 * (redact()), and so are those about devices not in Zabbix (LLDP / CDP neighbors, devices from the MAC address tables)
 * and subnets (L3 view) that only such hosts see. Only the owner (creator) or a Super admin can overwrite / delete a
 * layout; others use "Save as".
 * When saving, entries the saver cannot see are kept from the stored version (mergeHidden()).
 */

namespace Modules\LinkLens\Lib;


use Throwable;

class LayoutStore {

	public const MAX_BYTES = 6291456;	// 6 MB per layout (with a background image)
	/** Background image of a layout: a data: URL of a PNG / JPEG / WebP / GIF image, at most this many characters. */
	public const IMAGE_MAX = 4194304;
	public const MAX_LAYOUTS = 500;
	/** Layouts one user can own (Super admins: no limit of their own), so one user cannot take all MAX_LAYOUTS. */
	public const MAX_LAYOUTS_PER_USER = 100;
	/** Objects and arrays, and values (commas) of a layout text: far more than the entries sanitize() keeps. */
	private const MAX_JSON_NODES = 100000;
	private const MAX_JSON_VALUES = 500000;

	private const GUARD = "<?php http_response_code(404); exit; ?>\n";
	/** Longest metadata line read (name and user names: at most 100 characters each). */
	private const META_MAX = 8192;
	// bytes of an entry id: a link id holds the port names of its two ends (an LLDP port of up to 255 characters)
	private const ID_MAX = 1024;
	private const META_KEYS = ['name', 'updated', 'updated_by', 'owner'];
	/** "<" / ">" as \u003C / \u003E: layout text never forms "<?php" or "<?" in the guarded .php file. */
	private const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_HEX_TAG;
	private const TYPES = ['switch', 'router', 'firewall', 'server', 'wlan', 'pc', 'phone', 'cloud', 'other'];
	/** as newLayout() in linklens_map.js */
	private const SETTINGS = ['snap' => true, 'sketch' => false, 'flow' => true, 'ports' => true, 'traffic' => true,
		'util' => false, 'arrange' => 'tb', 'l3_arrange' => 'tb', 'mac' => false, 'elbow' => false];
	/** automatic arrangement styles (arrange: the physical view, l3_arrange: the L3 view): layered top-down /
	 * left-right, radial around the core, grid */
	private const ARRANGES = ['tb', 'lr', 'radial', 'grid'];

	// field => type, same whitelist as normalizeLayout() in assets/js/linklens_map_edit.js
	private const SPEC = [
		// url: link opened from the map; goto: saved layout opened from the map (drill-down)
		'node' => ['x' => 'num', 'y' => 'num', 'label' => 'text', 'color' => 'color', 'icon' => 'type',
			'hidden' => 'bool', 'url' => 'url', 'goto' => 'name'
		],
		'link' => ['hidden' => 'bool', 'bend' => 'num', 'shape' => 'shape', 'color' => 'color', 'style' => 'style',
			'width' => 'width', 'label' => 'text'
		],
		'custom_node' => ['id' => 'text', 'type' => 'type', 'label' => 'text', 'sub' => 'text', 'color' => 'color',
			'x' => 'num', 'y' => 'num', 'hostid' => 'digits', 'hidden' => 'bool', 'url' => 'url', 'goto' => 'name'
		],
		'custom_link' => ['id' => 'text', 'a' => 'text', 'b' => 'text', 'label' => 'text', 'color' => 'color',
			'style' => 'style', 'width' => 'width', 'bend' => 'num', 'shape' => 'shape', 'pa' => 'text', 'pb' => 'text',
			'bind' => 'bind', 'hidden' => 'bool'
		],
		'area' => ['id' => 'text', 'x' => 'num', 'y' => 'num', 'w' => 'size', 'h' => 'size', 'title' => 'text',
			'color' => 'color', 'members' => 'ids', 'url' => 'url', 'goto' => 'name'
		],
		'note' => ['id' => 'text', 'x' => 'num', 'y' => 'num', 'text' => 'long', 'color' => 'color', 'rot' => 'num',
			'scale' => 'scale'],
		// L3 view: position of a device / subnet ("net:<cidr>"), bend and shape of a line ("l3:...")
		'l3_node' => ['x' => 'num', 'y' => 'num'],
		'l3_link' => ['bend' => 'num', 'shape' => 'shape'],
		// background image under the map (world coordinates, opacity 0.1 to 1)
		'background' => ['src' => 'image', 'x' => 'num', 'y' => 'num', 'w' => 'size', 'h' => 'size',
			'opacity' => 'opacity'
		]
	];
	/** Entries by id: overrides of the physical view, positions / bends of the L3 view. */
	private const MAPS = ['nodes' => 'node', 'links' => 'link', 'l3_nodes' => 'l3_node', 'l3_links' => 'l3_link'];
	private const LISTS = [
		'custom_nodes' => ['custom_node', ['x', 'y'], 'c:'],
		'custom_links' => ['custom_link', ['a', 'b'], 'l:'],
		'areas' => ['area', ['x', 'y', 'w', 'h'], 'a:'],
		'notes' => ['note', ['x', 'y'], 'm:']
	];

	private string $dir;

	public function __construct(?string $dir = null) {
		$this->dir = rtrim($dir ?? self::configuredDir(), '/');
	}

	public static function configuredDir(): string {
		$manifest = json_decode((string) @file_get_contents(__DIR__.'/../manifest.json'), true);
		$dir = is_array($manifest) ? trim((string) ($manifest['config']['layout_dir'] ?? '')) : '';

		return $dir !== '' ? $dir : dirname(__DIR__).'/data';
	}

	/**
	 * A layout name: 1 to 100 characters of valid UTF-8 without control characters. Not UTF-8 (a request can send any
	 * bytes) could not be written to the layout file as JSON.
	 */
	public static function validName(string $name): bool {
		return $name !== '' && mb_check_encoding($name, 'UTF-8') && mb_strlen($name, 'UTF-8') <= 100
			&& !preg_match('/[\x00-\x1f\x7f]/', $name);
	}

	private function path(string $name): string {
		return $this->dir.'/layout_'.substr(sha1($name), 0, 20).'.php';
	}

	private function legacyPath(string $name): string {
		return $this->dir.'/layout_'.substr(sha1($name), 0, 20).'.json';
	}

	private function files(): array {
		return array_merge(glob($this->dir.'/layout_*.php') ?: [], glob($this->dir.'/layout_*.json') ?: []);
	}

	/** The whole layout of a file (any format). */
	private static function readFile(string $file): ?array {
		$raw = @file_get_contents($file);
		if ($raw === false) {
			return null;
		}
		if (strncmp($raw, '<?php', 5) === 0) {
			$pos = strpos($raw, "?>\n");
			$raw = $pos === false ? '' : substr($raw, $pos + 3);
			// json_encode() never writes a line break: one after the guard ends the metadata line
			$nl = strpos($raw, "\n");
			if ($nl !== false) {
				$raw = substr($raw, $nl + 1);
			}
		}
		$data = json_decode($raw, true);

		return is_array($data) ? $data : null;
	}

	/** Metadata line of a layout file (name, updated, updated_by, owner); null for files of older formats. */
	private static function readMeta(string $file): ?array {
		$fp = @fopen($file, 'rb');
		if ($fp === false) {
			return null;
		}
		$line = fgets($fp, strlen(self::GUARD) + 1) === self::GUARD ? fgets($fp, self::META_MAX) : false;
		fclose($fp);
		if ($line === false || substr($line, -1) !== "\n") {
			return null;
		}
		$meta = json_decode($line, true);

		return is_array($meta) && !empty($meta['linklens_meta']) && array_key_exists('name', $meta) ? $meta : null;
	}

	/** Metadata of every layout file: file => [name, updated, updated_by(, owner)]. */
	private function metas(): array {
		$out = [];
		foreach ($this->files() as $file) {
			// older formats (until migrate() has converted them): the whole file
			$meta = self::readMeta($file) ?? self::readFile($file);
			if ($meta !== null && array_key_exists('name', $meta)) {
				$out[$file] = array_intersect_key($meta, array_flip(self::META_KEYS));
			}
		}

		return $out;
	}

	/** Atomic write of a guarded layout file (guard, metadata line, layout). */
	private function writeFile(string $file, array $layout): bool {
		$meta = json_encode(['linklens_meta' => 1] + array_intersect_key($layout, array_flip(self::META_KEYS)),
			self::JSON_FLAGS
		);
		$json = json_encode(self::forJson($layout), self::JSON_FLAGS);
		if ($meta === false || $json === false) {
			return false;
		}
		$content = self::GUARD.$meta."\n".$json;
		$tmp = $this->dir.'/.tmp_'.bin2hex(random_bytes(8)).'.php';
		// a short write (disk full) returns fewer bytes, not false: never rename a truncated file over the layout
		if (@file_put_contents($tmp, $content) !== strlen($content) || !@rename($tmp, $file)) {
			@unlink($tmp);

			return false;
		}
		@chmod($file, 0660);

		return true;
	}

	/** @return resource */
	private function lock() {
		$lock = @fopen($this->dir.'/.lock', 'c');
		if ($lock === false) {
			throw $this->dirError(sprintf('cannot open lock file "%s/.lock"', $this->dir));
		}
		flock($lock, LOCK_EX);

		return $lock;
	}

	private static function unlock($lock): void {
		flock($lock, LOCK_UN);
		fclose($lock);
	}

	/**
	 * Convert files of older versions to the current format. Best effort. Legacy layout_<hash>.json files are
	 * downloadable on nginx; guarded files without the metadata line would be read whole by every list() and may
	 * hold a "<?" written before JSON_HEX_TAG.
	 */
	private function migrate(): void {
		$old = array_values(array_filter($this->files(), static fn(string $f): bool => self::readMeta($f) === null));
		if (!$old || !is_writable($this->dir)) {
			return;
		}
		try {
			$lock = $this->lock();
		}
		catch (Throwable $e) {
			return;
		}
		try {
			foreach ($old as $file) {
				$this->migrateFile($file);
			}
		}
		finally {
			self::unlock($lock);
		}
	}

	/** Convert one file of an older version (under the lock): legacy .json to the guarded .php, metadata line added. */
	private function migrateFile(string $file): void {
		if (!is_file($file) || self::readMeta($file) !== null) {
			return;	// converted meanwhile
		}
		$data = self::readFile($file);
		if ($data === null || !array_key_exists('name', $data)) {
			return;
		}
		$target = $this->path((string) $data['name']);
		if (substr($file, -5) === '.json') {
			if (is_file($target) || $this->writeFile($target, self::withMeta(self::sanitize($data), $data))) {
				@unlink($file);
			}
		}
		elseif ($target === $file) {
			$this->writeFile($file, self::withMeta(self::sanitize($data), $data));
		}
	}

	private static function withMeta(array $layout, array $meta): array {
		$layout['name'] = (string) ($meta['name'] ?? '');
		$layout['updated'] = (int) ($meta['updated'] ?? 0);
		$layout['updated_by'] = (string) ($meta['updated_by'] ?? '');
		if (is_array($meta['owner'] ?? null)) {
			$layout['owner'] = [
				'userid' => (string) ($meta['owner']['userid'] ?? ''),
				'username' => (string) ($meta['owner']['username'] ?? '')
			];
		}

		return $layout;
	}

	/** Exception for a directory problem: details (path) to the server log, generic text to the user. */
	private function dirError(string $detail): UserError {
		error_log('LinkLens: layout directory "'.$this->dir.'": '.$detail);

		return new UserError(I18n::t('The layout directory is not writable by the web server. See the web server error log.'));
	}

	// ------------------------------------------------------------------ ownership

	/**
	 * Owner of a layout. Layouts written before ownership was recorded belong to the user who saved them last.
	 * @return array ['userid' => string, 'username' => string]
	 */
	public static function owner(array $layout): array {
		return is_array($layout['owner'] ?? null)
			? $layout['owner']
			: ['userid' => '', 'username' => (string) ($layout['updated_by'] ?? '')];
	}

	/** @param array $user ['userid' => string, 'username' => string, 'super' => bool] */
	public static function canChange(?array $layout, array $user): bool {
		if ($layout === null || !empty($user['super'])) {
			return true;
		}
		$owner = self::owner($layout);

		return $owner['userid'] !== ''
			? $owner['userid'] === (string) ($user['userid'] ?? '')
			: $owner['username'] !== '' && $owner['username'] === (string) ($user['username'] ?? '');
	}

	public function list(?array $user = null): array {
		$this->migrate();
		$out = [];
		foreach ($this->metas() as $data) {
			$name = (string) $data['name'];
			if (!array_key_exists($name, $out)) {
				$out[$name] = [
					'name' => $name,
					'updated' => (int) ($data['updated'] ?? 0),
					'updated_by' => (string) ($data['updated_by'] ?? ''),
					'owner' => self::owner($data)['username']
				];
				if ($user !== null) {
					$out[$name]['can_edit'] = self::canChange($data, $user);
				}
			}
		}
		$out = array_values($out);
		usort($out, static fn(array $a, array $b): int => strnatcasecmp($a['name'], $b['name']));

		return $out;
	}

	public function get(string $name): ?array {
		foreach ([$this->path($name), $this->legacyPath($name)] as $file) {
			if (is_file($file)) {
				$data = self::readFile($file);
				if ($data !== null) {
					return self::withMeta(self::sanitize($data), $data);
				}
			}
		}

		return null;
	}

	/**
	 * The layout of a text sent by a browser (JSON), sanitized (sanitize()).
	 *
	 * @throws UserError  when it is too large or no JSON object
	 */
	public static function parse(string $json): array {
		// the size, and the number of objects, arrays and values: PHP holds each of them in memory (a text of 6 MB in
		// tiny objects takes hundreds of MB), before sanitize() keeps the entries it allows
		if (strlen($json) > self::MAX_BYTES || substr_count($json, '{') + substr_count($json, '[') > self::MAX_JSON_NODES
				|| substr_count($json, ',') > self::MAX_JSON_VALUES) {
			throw new UserError(I18n::t('Layout is too large.'));
		}
		$layout = json_decode($json, true, 32);
		if (!is_array($layout)) {
			throw new UserError(I18n::t('Layout is not valid JSON.'));
		}

		return self::sanitize($layout);
	}

	/**
	 * @param array         $user      ['userid' => string, 'username' => string, 'super' => bool]
	 * @param callable|null $readable   fn(array $hostids): array  hostids the saving user can read
	 * @param callable|null $neighbors  fn(array $scope, bool $mac): array  devices not in Zabbix the saving user can
	 *                                  see on the map of the layout's hosts (scope: ['groupids' => [..],
	 *                                  'hostids' => [..]]; $mac: with those from the MAC address tables), as
	 *                                  Access::visibleNeighbors(); null: not checked
	 * @param callable|null $subnets    fn(array $scope): array  subnets of the L3 view the saving user can see there,
	 *                                  as Access::visibleSubnets(); null: not checked
	 *
	 * @throws UserError  code 409 on conflict (somebody saved after $base_updated), 403 if not the owner
	 */
	public function save(string $name, string $json, array $user, int $base_updated, bool $force,
			?callable $readable = null, ?callable $neighbors = null, ?callable $subnets = null): array {
		if (!self::validName($name)) {
			throw new UserError(I18n::t('Invalid layout name.'));
		}
		$layout = self::parse($json);
		$this->ensureDir();

		// devices not in Zabbix and subnets the user can see (API reads: before the lock); only when either version
		// has any
		$ext = null;
		$nets = null;
		if ($readable !== null && ($neighbors !== null || $subnets !== null)) {
			$stored = $this->get($name);
			if ($neighbors !== null && (self::hasExtRefs($layout) || ($stored !== null && self::hasExtRefs($stored)))) {
				$ext = $neighbors($layout['scope'],
					self::hasMacRefs($layout) || ($stored !== null && self::hasMacRefs($stored))
				);
			}
			if ($subnets !== null && (self::hasNetRefs($layout) || ($stored !== null && self::hasNetRefs($stored)))) {
				$nets = $subnets($layout['scope']);
			}
		}

		$file = $this->path($name);
		$lock = $this->lock();

		try {
			$current = $this->get($name);
			$this->assertCanSave($name, $current, $user, $base_updated, $force);
			// saved by someone else since the read above, with entries that were not checked then: checked now (API
			// reads under the lock, rare); else the entries hidden from this user would count as seen and be lost
			if ($readable !== null && $current !== null) {
				if ($ext === null && $neighbors !== null && self::hasExtRefs($current)) {
					$ext = $neighbors($layout['scope'], self::hasMacRefs($layout) || self::hasMacRefs($current));
				}
				if ($nets === null && $subnets !== null && self::hasNetRefs($current)) {
					$nets = $subnets($layout['scope']);
				}
			}
			if ($readable !== null) {
				$layout = self::mergeHidden($layout, $current, $readable, $ext, $nets);
			}
			$owner = self::ownerAfterSave($current, $user);
			$layout = self::withMeta($layout, [
				'name' => $name,
				'updated' => max(time(), (int) ($current['updated'] ?? 0) + 1),
				'updated_by' => (string) $user['username'],
				'owner' => $owner
			]);

			if (!$this->writeFile($file, $layout)) {
				throw $this->dirError(sprintf('cannot write "%s"', $file));
			}
			if (is_file($this->legacyPath($name))) {
				@unlink($this->legacyPath($name));
			}
		}
		finally {
			self::unlock($lock);
		}

		return ['name' => $name, 'updated' => $layout['updated'], 'updated_by' => $layout['updated_by'],
			'owner' => $owner['username']
		];
	}

	/**
	 * Whether $user may save over $current (null: a new layout): within the limits of layouts, the owner or a Super
	 * admin, and nobody saved after $base_updated (unless $force).
	 *
	 * @throws UserError  code 409 on conflict, 403 if not the owner
	 */
	private function assertCanSave(string $name, ?array $current, array $user, int $base_updated, bool $force): void {
		if ($current === null && $this->tooManyLayouts($user)) {
			throw new UserError(I18n::t('Too many layouts.'));
		}
		if (!$this->mayChange($name, $current, $user)) {
			throw self::forbidden($current ?? []);
		}
		if ($current !== null && !$force && $base_updated > 0 && (int) ($current['updated'] ?? 0) !== $base_updated) {
			throw new UserError((string) ($current['updated_by'] ?? ''), 409);
		}
	}

	/**
	 * A new layout would exceed MAX_LAYOUTS, or MAX_LAYOUTS_PER_USER of $user. Super admins have neither limit: other
	 * users who filled the storage cannot keep them from saving.
	 */
	private function tooManyLayouts(array $user): bool {
		if (!empty($user['super'])) {
			return false;
		}

		return count($this->files()) >= self::MAX_LAYOUTS
			|| count(array_filter($this->metas(), static fn(array $m): bool => self::canChange($m, $user)))
				>= self::MAX_LAYOUTS_PER_USER;
	}

	/**
	 * Whether $user may change the layout $name as it is stored ($current: get()). A file that cannot be read (cut
	 * short, edited by hand) has no known owner: only a Super admin.
	 */
	private function mayChange(string $name, ?array $current, array $user): bool {
		if ($current === null && empty($user['super'])
				&& (is_file($this->path($name)) || is_file($this->legacyPath($name)))) {
			return false;
		}

		return self::canChange($current, $user);
	}

	/**
	 * Owner after $user saved: the creator of a new layout, else the recorded owner (a Super admin editing keeps it);
	 * a layout without a recorded owner becomes the saver's.
	 */
	private static function ownerAfterSave(?array $current, array $user): array {
		if ($current !== null && (is_array($current['owner'] ?? null) || !empty($user['super']))) {
			return self::owner($current);
		}

		return ['userid' => (string) $user['userid'], 'username' => (string) $user['username']];
	}

	/** @throws UserError  403 if the user is not the owner / Super admin */
	public function delete(string $name, array $user): bool {
		if (!is_dir($this->dir)) {
			return true;
		}
		$lock = $this->lock();
		try {
			$current = $this->get($name);
			if (!$this->mayChange($name, $current, $user)) {
				throw self::forbidden($current ?? []);
			}
			$ok = true;
			foreach ([$this->path($name), $this->legacyPath($name)] as $file) {
				if (is_file($file)) {
					$ok = @unlink($file) && $ok;
				}
			}
		}
		finally {
			self::unlock($lock);
		}

		return $ok;
	}

	private static function forbidden(array $current): UserError {
		return new UserError(I18n::t('Only the owner ({owner}) or a Super admin can change this layout. Use "Save as" to keep your own copy.',
			['owner' => self::owner($current)['username'] ?: '?']
		), 403);
	}

	// ------------------------------------------------------------------ host permissions

	/**
	 * Hostids an entry refers to: node "h:<id>", link "h:<id>/i3|x:..../n...", line of the L3 view
	 * "l3:h:<id>|<cidr>", subnet of one place "net:<cidr>|h:<id>" / "l3:<cidr>|h:<id>" (a subnet used in several
	 * places, named after a device of the place: L3Topology::graph()), the devices on a port of a host
	 * "g:<id>:<ifindex>" (a group from its MAC address table, and the lines to it: MacTables::devices()),
	 * routing neighbors of the L3 view "rt|<protocol>|h:<id>|h:<id>", custom node hostid, binds.
	 */
	private static function idRefs(string $id): array {
		preg_match_all('/(?:^|^l3:|\|)(?:h:(\d+)|g:(\d+):\d+)(?=\/|\||$)/', $id, $m);

		return array_values(array_filter(array_merge($m[1], $m[2]), 'strlen'));
	}

	/**
	 * Devices not in Zabbix an entry refers to: an LLDP / CDP neighbor "x:<hash>" (link ".../i3|x:<hash>/n...",
	 * "l3:x:<hash>|...") or a device from the MAC address tables "m:<address>" (link ".../i3|m:<address>/m...").
	 */
	private static function extRefs(string $id): array {
		preg_match_all('/(?:^|^l3:|\|)(x:[0-9a-f]+|m:[0-9a-f]{12})(?=\/|\||$)/', $id, $m);

		return $m[1];
	}

	/**
	 * Subnet an entry of the L3 view is about: node "net:<network>/<length>", line "l3:<network>/<length>" (two devices
	 * joined directly) or "l3:<node>|<network>/<length>", the first two with "|<node>" when the subnet is used in
	 * several places (that device is checked as the other hosts / neighbors: idRefs(), extRefs()); null for the other
	 * entries.
	 */
	private static function netRef(string $id): ?string {
		return preg_match('/^(?:net:|l3:(?:.*?\|)?)(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2})(?:\|(?:h:\d+|x:[0-9a-f]+|m:[0-9a-f]{12}|g:\d+:\d+))?$/D',
			$id, $m
		) ? $m[1] : null;
	}

	/** Whether a layout refers to subnets of the L3 view (then redact() needs the subnets the user can see). */
	public static function hasNetRefs(array $layout): bool {
		foreach (array_keys(self::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				if (self::netRef((string) $id) !== null) {
					return true;
				}
			}
		}

		return false;
	}

	/** Whether a layout refers to devices not in Zabbix (then redact() needs those the user can see). */
	public static function hasExtRefs(array $layout): bool {
		foreach (self::layoutExtRefs($layout) as $ref) {
			return true;
		}

		return false;
	}

	/**
	 * Whether a layout refers to devices from the MAC address tables ("m:<address>": the devices the user can see
	 * are then needed with those, Access::visibleNeighbors()).
	 */
	public static function hasMacRefs(array $layout): bool {
		foreach (self::layoutExtRefs($layout) as $ref) {
			if (strncmp($ref, 'm:', 2) === 0) {
				return true;
			}
		}

		return false;
	}

	/** Every reference of a layout to a device not in Zabbix (extRefs()): entry ids, line ends, area members. */
	private static function layoutExtRefs(array $layout): \Generator {
		foreach (array_keys(self::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				yield from self::extRefs((string) $id);
			}
		}
		foreach ($layout['custom_links'] ?? [] as $l) {
			yield from self::extRefs((string) ($l['a'] ?? ''));
			yield from self::extRefs((string) ($l['b'] ?? ''));
		}
		foreach ($layout['areas'] ?? [] as $a) {
			foreach ($a['members'] ?? [] as $m) {
				yield from self::extRefs((string) $m);
			}
		}
	}

	/** All hostids referenced by a layout. */
	public static function hostRefs(array $layout): array {
		$ids = [];
		foreach (array_keys(self::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				$ids = array_merge($ids, self::idRefs((string) $id));
			}
		}
		foreach ($layout['custom_nodes'] ?? [] as $n) {
			if (($n['hostid'] ?? '') !== '') {
				$ids[] = (string) $n['hostid'];
			}
		}
		foreach ($layout['custom_links'] ?? [] as $l) {
			$ids = array_merge($ids, self::idRefs((string) ($l['a'] ?? '')), self::idRefs((string) ($l['b'] ?? '')));
			if (is_array($l['bind'] ?? null)) {
				$ids[] = (string) $l['bind']['hostid'];
			}
		}
		foreach ($layout['areas'] ?? [] as $a) {
			foreach ($a['members'] ?? [] as $m) {
				$ids = array_merge($ids, self::idRefs((string) $m));
			}
		}

		return array_values(array_unique($ids));
	}

	/**
	 * Remove every entry bound to a host that is not in $readable (hostid => true): node / link overrides,
	 * custom devices bound to the host (label, note, IP) and custom lines bound to it or attached to removed devices.
	 * With $ext ("x:" / "m:" node id => true: the devices not in Zabbix the user can see, Access::visibleNeighbors()),
	 * also every entry about another device not in Zabbix (an LLDP / CDP neighbor, or a device from the MAC address
	 * tables, seen only by hosts the user cannot read): its overrides, the lines attached to it and its area
	 * memberships. null: devices not in Zabbix are not checked.
	 * With $nets ("<network>/<length>" => true: the subnets of the L3 view the user can see, Access::visibleSubnets()),
	 * also every entry of the L3 view about another subnet (one only hosts the user cannot read have addresses in): its
	 * position and the lines to it. null: subnets are not checked.
	 */
	public static function redact(array $layout, array $readable, ?array $ext = null, ?array $nets = null): array {
		$visible = static function (array $ids) use ($readable): bool {
			foreach ($ids as $id) {
				if (!array_key_exists($id, $readable)) {
					return false;
				}
			}

			return true;
		};
		// an entry (node / link id, line end, area member): its hosts readable, its neighbors not in Zabbix and its
		// subnet visible
		$shown = static function (string $ref) use ($visible, $ext, $nets): bool {
			if (!$visible(self::idRefs($ref))) {
				return false;
			}
			if ($nets !== null) {
				$net = self::netRef($ref);
				if ($net !== null && !array_key_exists($net, $nets)) {
					return false;
				}
			}
			if ($ext !== null) {
				foreach (self::extRefs($ref) as $x) {
					if (!array_key_exists($x, $ext)) {
						return false;
					}
				}
			}

			return true;
		};
		foreach (array_keys(self::MAPS) as $key) {
			foreach (array_keys($layout[$key] ?? []) as $id) {
				if (!$shown((string) $id)) {
					unset($layout[$key][$id]);
				}
			}
		}
		$removed = [];
		$layout['custom_nodes'] = array_values(array_filter($layout['custom_nodes'] ?? [],
			static function (array $n) use ($visible, &$removed): bool {
				if (($n['hostid'] ?? '') !== '' && !$visible([(string) $n['hostid']])) {
					$removed[(string) $n['id']] = true;

					return false;
				}

				return true;
			}
		));
		$layout['custom_links'] = array_values(array_filter($layout['custom_links'] ?? [],
			static fn(array $l): bool => !array_key_exists((string) $l['a'], $removed)
				&& !array_key_exists((string) $l['b'], $removed)
				&& $shown((string) $l['a']) && $shown((string) $l['b'])
				&& (!is_array($l['bind'] ?? null) || $visible([(string) $l['bind']['hostid']]))
		));
		foreach ($layout['areas'] ?? [] as $i => $a) {
			if (is_array($a['members'] ?? null)) {
				$layout['areas'][$i]['members'] = array_values(array_filter($a['members'],
					static fn($m): bool => !array_key_exists((string) $m, $removed) && $shown((string) $m)
				));
			}
		}

		return $layout;
	}

	/** @param callable $readable  fn(array $hostids): array */
	public static function readableSet(array $hostids, callable $readable): array {
		return $hostids ? array_fill_keys(array_map('strval', $readable($hostids)), true) : [];
	}

	/**
	 * Saving: the user may not write entries about hosts they cannot read (or neighbors not in Zabbix / subnets they
	 * cannot see: $ext, $nets as in redact()), and must not delete the entries of the stored version that were hidden
	 * from them (they never saw them).
	 */
	public static function mergeHidden(array $incoming, ?array $current, callable $readable, ?array $ext = null,
			?array $nets = null): array {
		$ok = self::readableSet(array_values(array_unique(array_merge(self::hostRefs($incoming),
			$current !== null ? self::hostRefs($current) : []
		))), $readable);
		$incoming = self::redact($incoming, $ok, $ext, $nets);
		if ($current === null) {
			return $incoming;
		}
		$shown = self::redact($current, $ok, $ext, $nets);
		foreach (array_keys(self::MAPS) as $key) {
			foreach (array_diff_key($current[$key] ?? [], $shown[$key] ?? []) as $id => $item) {
				$incoming[$key][$id] = $item;
			}
		}
		// the entries hidden from the user stay as they are: an entry of the same id sent by the user (who never saw
		// that id) does not replace or delete them, and is left out
		foreach (['custom_nodes', 'custom_links'] as $key) {
			$shown_ids = array_fill_keys(array_map('strval', array_column($shown[$key], 'id')), true);
			$hidden = array_values(array_filter($current[$key] ?? [],
				static fn(array $item): bool => !array_key_exists((string) $item['id'], $shown_ids)
			));
			if ($hidden) {
				$hidden_ids = array_fill_keys(array_map('strval', array_column($hidden, 'id')), true);
				$incoming[$key] = array_merge(array_values(array_filter($incoming[$key],
					static fn(array $item): bool => !array_key_exists((string) $item['id'], $hidden_ids)
				)), $hidden);
			}
		}
		// area members the user did not see stay members (of the same area, when it is kept)
		$hidden_members = [];
		foreach ($current['areas'] ?? [] as $i => $a) {
			$hidden = array_diff($a['members'] ?? [], $shown['areas'][$i]['members'] ?? []);
			if ($hidden) {
				$hidden_members[(string) $a['id']] = $hidden;
			}
		}
		foreach ($incoming['areas'] ?? [] as $i => $a) {
			if (is_array($a['members'] ?? null) && array_key_exists((string) $a['id'], $hidden_members)) {
				$incoming['areas'][$i]['members'] = array_values(array_unique(array_merge($a['members'],
					$hidden_members[(string) $a['id']]
				)));
			}
		}

		return $incoming;
	}

	/** nodes / links / l3_nodes / l3_links (and their entries) as JSON objects, also when empty. */
	public static function forJson(array $layout): array {
		foreach (array_keys(self::MAPS) as $key) {
			if (array_key_exists($key, $layout)) {
				$layout[$key] = (object) array_map(static fn($v) => (object) $v, (array) $layout[$key]);
			}
		}

		return $layout;
	}

	// ------------------------------------------------------------------ sanitizing

	/**
	 * Rebuild a layout from the whitelist: layouts are rendered into SVG markup in every viewer's browser,
	 * so only known fields with the expected types are kept (numbers, #rgb colors, enums, limited strings).
	 */
	public static function sanitize(array $src): array {
		$out = ['v' => 1, 'settings' => self::sanitizeSettings($src['settings'] ?? null)];
		foreach (self::MAPS as $key => $spec) {
			$out[$key] = self::sanitizeMap($src[$key] ?? null, self::SPEC[$spec]);
		}
		foreach (self::LISTS as $key => [$spec, $required, $prefix]) {
			$out[$key] = self::sanitizeList($src[$key] ?? null, self::SPEC[$spec], $required, $prefix);
		}
		$background = self::pick($src['background'] ?? null, self::SPEC['background']);
		if (count($background) === count(self::SPEC['background'])
				|| (count($background) === count(self::SPEC['background']) - 1 && !array_key_exists('opacity', $background))) {
			$out['background'] = $background;
		}
		$out['scope'] = [
			'groupids' => self::sanitizeIds($src['scope']['groupids'] ?? null),
			'hostids' => self::sanitizeIds($src['scope']['hostids'] ?? null)
		];

		return $out;
	}

	/** Settings of the editor: the known ones of the expected types, defaults for the others. */
	private static function sanitizeSettings($src): array {
		$settings = self::SETTINGS;
		if (!is_array($src)) {
			return $settings;
		}
		foreach ($settings as $key => $default) {
			$value = $src[$key] ?? null;
			if (is_bool($default) ? is_bool($value) : in_array($value, self::ARRANGES, true)) {
				$settings[$key] = $value;
			}
		}
		// layouts saved before the L3 view had a style of its own: the one of the physical view, as then
		if (!in_array($src['l3_arrange'] ?? null, self::ARRANGES, true)) {
			$settings['l3_arrange'] = $settings['arrange'];
		}

		return $settings;
	}

	/** Entries by id (node / link overrides): at most 5,000, ids of at most ID_MAX bytes. */
	private static function sanitizeMap($src, array $spec): array {
		$map = [];
		foreach (array_slice(is_array($src) ? $src : [], 0, 5000, true) as $id => $item) {
			$id = (string) $id;
			if ($id !== '' && strlen($id) <= self::ID_MAX) {
				$map[$id] = self::pick($item, $spec);
			}
		}

		return $map;
	}

	/** List of entries (devices, lines, areas, notes): at most 2,000 with the $required fields, ids added. */
	private static function sanitizeList($src, array $spec, array $required, string $prefix): array {
		$list = [];
		$seen = [];
		foreach (array_slice(is_array($src) ? array_values($src) : [], 0, 2000) as $item) {
			$item = self::pick($item, $spec);
			if (count(array_intersect_key(array_flip($required), $item)) === count($required)) {
				// an id of another kind (a device of the map: "h:...") or of an entry before gets a new one
				$id = (string) ($item['id'] ?? '');
				if (strncmp($id, $prefix, strlen($prefix)) !== 0 || array_key_exists($id, $seen)) {
					$item['id'] = $prefix.bin2hex(random_bytes(4));
				}
				$seen[(string) $item['id']] = true;
				$list[] = $item;
			}
		}

		return $list;
	}

	/** Group / host ids of the scope: at most 1,000. */
	private static function sanitizeIds($src): array {
		$ids = [];
		foreach (array_slice(is_array($src) ? $src : [], 0, 1000) as $id) {
			if ((is_string($id) || is_int($id)) && preg_match('/^\d{1,20}$/D', (string) $id)) {
				$ids[] = (string) $id;
			}
		}

		return $ids;
	}

	private static function pick($src, array $spec): array {
		if (!is_array($src)) {
			return [];
		}
		$out = [];
		foreach (array_intersect_key($spec, $src) as $key => $type) {
			$value = self::cleanValue($type, $src[$key]);
			if ($value !== null) {
				$out[$key] = $value;
			}
		}

		return $out;
	}

	private static function cleanValue(string $type, $v) {
		switch ($type) {
			case 'num':
			case 'size':
			case 'width':
			case 'scale':
			case 'opacity':
				return self::cleanNumber($type, $v);

			case 'url':
				return is_string($v) ? self::cleanUrl($v) : null;

			case 'name':	// a layout name (drill-down)
				return is_string($v) && self::validName($v) ? $v : null;

			case 'image':
				return is_string($v) && strlen($v) <= self::IMAGE_MAX
					&& preg_match('#^data:image/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$#D', $v) ? $v : null;

			case 'bool':
				return is_bool($v) ? $v : null;

			case 'color':
				return is_string($v) && ($v === '' || preg_match('/^#[0-9a-fA-F]{3,8}$/D', $v)) ? $v : null;

			case 'text':
				return is_string($v) || is_int($v) || is_float($v) ? mb_substr((string) $v, 0, 200) : null;

			case 'long':
				return is_string($v) ? mb_substr($v, 0, 5000) : null;

			case 'digits':
				return (is_string($v) || is_int($v)) && preg_match('/^\d{1,20}$/D', (string) $v) ? (string) $v : null;

			case 'type':
				return is_string($v) && in_array($v, self::TYPES, true) ? $v : null;

			case 'style':
				return in_array($v, ['solid', 'dashed', 'dotted'], true) ? $v : null;

			case 'shape':	// a line: curved (or straight) / right angles
				return in_array($v, ['curve', 'elbow'], true) ? $v : null;

			case 'ids':	// list of distinct ids (devices / notes moving with an area)
				return is_array($v) ? self::cleanIds($v) : null;

			case 'bind':
				if (!is_array($v)) {
					return null;
				}
				$hostid = self::cleanValue('digits', $v['hostid'] ?? null);
				$ifindex = self::cleanValue('digits', $v['ifindex'] ?? null);

				return $hostid !== null && $ifindex !== null ? ['hostid' => $hostid, 'ifindex' => $ifindex] : null;
		}

		return null;
	}

	/**
	 * Link of a device or area: http(s) URL, or a relative one (Zabbix page); no other scheme (javascript: ...), at most
	 * 2,048 characters, no spaces or markup characters. null when not valid.
	 */
	public static function cleanUrl(string $v): ?string {
		$v = trim($v);

		return $v !== '' && strlen($v) <= 2048 && !preg_match('/[\s<>"\x00-\x1f\x7f]/', $v)
			&& (preg_match('#^https?://[^/]#i', $v) || !preg_match('#^(?:[a-z][a-z0-9+.\-]*:|//)#i', $v)) ? $v : null;
	}

	/**
	 * A coordinate ('num'), size ('size': at least 20), line width ('width': 0 to 20) or size of a note ('scale': factor
	 * of its natural size, 0.5 to 4, as NOTE_SCALE in assets/js/linklens_map.js); null when not a number.
	 */
	private static function cleanNumber(string $type, $v) {
		if ((!is_int($v) && !is_float($v) && !(is_string($v) && is_numeric($v))) || !is_finite((float) $v)) {
			return null;
		}
		$n = max(-1000000, min(1000000, (float) $v));
		if ($type === 'size') {
			$n = max(20, $n);
		}
		elseif ($type === 'width') {
			$n = max(0, min(20, $n));
		}
		elseif ($type === 'scale') {
			$n = max(0.5, min(4, $n));
		}
		elseif ($type === 'opacity') {
			$n = max(0.1, min(1, $n));
		}

		return floor($n) == $n ? (int) $n : $n;
	}

	/** Distinct ids (strings of at most ID_MAX bytes), at most 5,000. */
	private static function cleanIds(array $v): array {
		$ids = [];
		foreach (array_slice(array_values($v), 0, 5000) as $id) {
			if (is_string($id) && $id !== '' && strlen($id) <= self::ID_MAX) {
				$ids[$id] = true;
			}
		}

		return array_map('strval', array_keys($ids));
	}

	private function ensureDir(): void {
		if (!is_dir($this->dir) && !@mkdir($this->dir, 0770, true)) {
			throw $this->dirError('cannot create the directory');
		}
		if (!is_writable($this->dir)) {
			throw $this->dirError('the directory is not writable by the web server user');
		}
		if (!is_file($this->dir.'/.htaccess')) {
			@file_put_contents($this->dir.'/.htaccess', "Require all denied\n");
		}
	}
}
