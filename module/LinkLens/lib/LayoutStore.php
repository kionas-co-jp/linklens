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
 * A layout read from a file or a request is rebuilt from a whitelist (LayoutSanitizer).
 *
 * Access: every Zabbix user can read layouts, but entries bound to hosts the user cannot read are removed
 * (LayoutAccess::redact()), and so are those about devices not in Zabbix (LLDP / CDP neighbors, devices from the MAC
 * address tables) and subnets (L3 view) that only such hosts see. Only the owner (creator) or a Super admin can
 * overwrite / delete a layout; others use "Save as".
 * When saving, entries the saver has not seen are kept from the stored version (LayoutAccess::mergeHidden()).
 */

namespace Modules\LinkLens\Lib;

use Throwable;

class LayoutStore {

	public const MAX_BYTES = 6291456;	// 6 MB per layout (with a background image)
	public const MAX_LAYOUTS = 500;
	/** Layouts one user can own (Super admins: no limit of their own), so one user cannot take all MAX_LAYOUTS. */
	public const MAX_LAYOUTS_PER_USER = 100;
	/** Objects and arrays, and values (commas) of a layout text: far more than the entries sanitize() keeps. */
	private const MAX_JSON_NODES = 100000;
	private const MAX_JSON_VALUES = 500000;

	/** Longest metadata line read (name and user names: at most 100 characters each). */
	private const META_MAX = 8192;
	private const META_KEYS = ['name', 'updated', 'updated_by', 'owner'];
	/** "<" / ">" as \u003C / \u003E: layout text never forms "<?php" or "<?" in the guarded .php file. */
	private const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_HEX_TAG;

	private string $dir;
	private DataDir $dataDir;

	public function __construct(?string $dir = null) {
		$this->dir = rtrim($dir ?? self::configuredDir(), '/');
		$this->dataDir = new DataDir($this->dir);
	}

	public static function configuredDir(): string {
		$manifest = json_decode((string) @file_get_contents(__DIR__.'/../manifest.json'), true);
		$dir = is_array($manifest) ? trim((string) ($manifest['config']['layout_dir'] ?? '')) : '';

		return $dir !== '' ? $dir : dirname(__DIR__).'/data';
	}

	private function path(string $name): string {
		return $this->dir.'/layout_'.substr(sha1($name), 0, 20).'.php';
	}

	private function legacyPath(string $name): string {
		return $this->dir.'/layout_'.substr(sha1($name), 0, 20).'.json';
	}

	/**
	 * The layout files, the guarded ones first. The names of the directory are matched, not a pattern with its path
	 * (glob()): a configured path can hold "[", "*" or "?".
	 */
	private function files(): array {
		$names = @scandir($this->dir) ?: [];
		$out = [];
		foreach (['layout_*.php', 'layout_*.json'] as $pattern) {
			foreach ($names as $name) {
				if (fnmatch($pattern, $name)) {
					$out[] = $this->dir.'/'.$name;
				}
			}
		}

		return $out;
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
		$line = fgets($fp, strlen(DataDir::GUARD) + 1) === DataDir::GUARD ? fgets($fp, self::META_MAX) : false;
		fclose($fp);
		if ($line === false || substr($line, -1) !== "\n") {
			return null;
		}
		$meta = json_decode($line, true);

		return is_array($meta) && !empty($meta['linklens_meta']) && array_key_exists('name', $meta) ? $meta : null;
	}

	/**
	 * Metadata of every layout file: file => [name, updated, updated_by(, owner)]. A file whose stored name is not the
	 * one of its file name (copied or edited by hand) is left out: get() and delete() would not find it by that name.
	 */
	private function metas(): array {
		$out = [];
		foreach ($this->files() as $file) {
			// older formats (until migrate() has converted them): the whole file
			$meta = self::readMeta($file) ?? self::readFile($file);
			if ($meta !== null && $this->isFileOf($file, $meta['name'] ?? null)) {
				// as get() gives them: a line edited by hand can hold anything
				$out[$file] = array_intersect_key(self::withMeta([], $meta), array_flip(self::META_KEYS));
			}
		}

		return $out;
	}

	/** $file is the file (of the current or the older format) of the layout named $name. */
	private function isFileOf(string $file, $name): bool {
		return is_scalar($name)
			&& in_array($file, [$this->path((string) $name), $this->legacyPath((string) $name)], true);
	}

	/** Atomic write of a guarded layout file (guard, metadata line, layout). */
	private function writeFile(string $file, array $layout): bool {
		$meta = json_encode(['linklens_meta' => 1] + array_intersect_key($layout, array_flip(self::META_KEYS)),
			self::JSON_FLAGS
		);
		$json = json_encode(LayoutSanitizer::forJson($layout), self::JSON_FLAGS);
		if ($meta === false || $json === false) {
			return false;
		}
		$content = DataDir::GUARD.$meta."\n".$json;
		$tmp = $this->dir.'/.tmp_'.bin2hex(random_bytes(8)).'.php';
		// a short write (disk full) returns fewer bytes, not false: never rename a truncated file over the layout. The
		// mode before the rename: the layout is never readable by others under its name
		if (@file_put_contents($tmp, $content) !== strlen($content) || !@chmod($tmp, DataDir::FILE_MODE)
				|| !@rename($tmp, $file)) {
			@unlink($tmp);

			return false;
		}

		return true;
	}

	/** @return resource */
	private function lock() {
		$lock = @fopen($this->dir.'/.lock', 'c');
		if ($lock === false) {
			throw $this->dataDir->error(sprintf('cannot open lock file "%s/.lock"', $this->dir));
		}
		if (!flock($lock, LOCK_EX)) {
			fclose($lock);
			throw $this->dataDir->error(sprintf('cannot lock "%s/.lock"', $this->dir));
		}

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
		if (!is_writable($this->dir)) {
			return;
		}
		// a file that is not converted (no layout, the name of another layout) stays an old one: found out here, so
		// that the lock is taken only when there is something to convert
		$old = array_values(array_filter($this->files(), fn(string $f): bool => $this->convertible($f) !== null));
		if (!$old) {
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

	/**
	 * The layout of a file of an older version that migrateFile() converts; null for a file of the current format, one
	 * that holds no layout, and one under the name of another layout (left as it is: neither converted nor taken away).
	 */
	private function convertible(string $file): ?array {
		if (!is_file($file) || self::readMeta($file) !== null) {
			return null;
		}
		$data = self::readFile($file);

		return $data !== null && $this->isFileOf($file, $data['name'] ?? null) ? $data : null;
	}

	/** Convert one file of an older version (under the lock): legacy .json to the guarded .php, metadata line added. */
	private function migrateFile(string $file): void {
		$data = $this->convertible($file);
		if ($data === null) {
			return;	// converted meanwhile (or not a file to convert)
		}
		$target = $this->path((string) $data['name']);
		if (substr($file, -5) === '.json') {
			if (is_file($target)
					|| $this->writeFile($target, self::withMeta(LayoutSanitizer::sanitize($data), $data))) {
				@unlink($file);
			}
		}
		elseif ($target === $file) {
			$this->writeFile($file, self::withMeta(LayoutSanitizer::sanitize($data), $data));
		}
	}

	/** $layout with the metadata $meta (of a file: any value that is not a text or a number counts as missing). */
	private static function withMeta(array $layout, array $meta): array {
		$text = static fn($value): string => is_scalar($value) ? (string) $value : '';
		$layout['name'] = $text($meta['name'] ?? '');
		$layout['updated'] = (int) $text($meta['updated'] ?? 0);
		$layout['updated_by'] = $text($meta['updated_by'] ?? '');
		if (is_array($meta['owner'] ?? null)) {
			$layout['owner'] = [
				'userid' => $text($meta['owner']['userid'] ?? ''),
				'username' => $text($meta['owner']['username'] ?? '')
			];
		}

		return $layout;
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
					return self::withMeta(LayoutSanitizer::sanitize($data), $data);
				}
			}
		}

		return null;
	}

	/**
	 * The layout of a text sent by a browser (JSON), sanitized (sanitize()). $whole (a layout to be saved): one with
	 * more entries than a layout holds is refused; sanitize() would keep the first ones, and the layout would be saved
	 * without the others.
	 *
	 * @throws UserError  when it is too large or no JSON object
	 */
	public static function parse(string $json, bool $whole = false): array {
		$src = self::decode($json);
		if ($whole && LayoutSanitizer::exceedsLimits($src)) {
			throw new UserError(I18n::t('Layout is too large.'));
		}

		return LayoutSanitizer::sanitize($src);
	}

	/**
	 * The JSON object (or array) of a text sent by a browser.
	 *
	 * @throws UserError  when it is too large or no JSON object
	 */
	private static function decode(string $json): array {
		// the size, and the number of objects, arrays and values: PHP holds each of them in memory (a text of 6 MB in
		// tiny objects takes hundreds of MB), before sanitize() keeps the entries it allows
		if (strlen($json) > self::MAX_BYTES || substr_count($json, '{') + substr_count($json, '[') > self::MAX_JSON_NODES
				|| substr_count($json, ',') > self::MAX_JSON_VALUES) {
			throw new UserError(I18n::t('Layout is too large.'));
		}
		$data = json_decode($json, true, 32);
		if (!is_array($data)) {
			throw new UserError(I18n::t('Layout is not valid JSON.'));
		}

		return $data;
	}

	/**
	 * Save a layout as a browser sent it.
	 *
	 * @param array      $request  ['name' => string, 'layout' => string (JSON),
	 *                             'base_updated' => int   "updated" of the version the browser loaded (0: none),
	 *                             'force' => bool         save over a version saved after that one,
	 *                             'seen' => string|null   JSON: the ids of the entries the browser was sent of that
	 *                                                     version (LayoutAccess::seen()); null: not told]
	 * @param array      $user     ['userid' => string, 'username' => string, 'super' => bool]
	 * @param array|null $viewer   what the saving user can see (LayoutAccess::viewer()): of the hosts, and of the
	 *                             devices not in Zabbix and the subnets on the map of the layout's hosts (its
	 *                             "scope"); null: everything (no entry is hidden from them)
	 *
	 * @return array  name, updated, updated_by, owner (the user name) and "skipped": the ids of the entries sent that
	 *                were not saved as sent (LayoutAccess::mergeHidden())
	 *
	 * @throws UserError  code CONFLICT when somebody saved after base_updated, FORBIDDEN if not the owner
	 */
	public function save(array $request, array $user, ?array $viewer = null): array {
		$name = (string) ($request['name'] ?? '');
		if (!LayoutSanitizer::validName($name)) {
			throw new UserError(I18n::t('Invalid layout name.'));
		}
		$layout = self::parse((string) ($request['layout'] ?? ''), true);
		$seen = ($request['seen'] ?? null) !== null ? LayoutAccess::seen(self::decode((string) $request['seen'])) : null;
		$base_updated = (int) ($request['base_updated'] ?? 0);
		$this->dataDir->ensure();

		// devices not in Zabbix and subnets the user can see (API reads: before the lock); only when either version
		// has any
		$refs = $viewer !== null
			? LayoutAccess::visibleRefs([$layout, $this->get($name)], $layout['scope'], $viewer)
			: [null, null];
		$lock = $this->lock();

		try {
			$current = $this->get($name);
			$this->assertCanSave($name, $current, $user, $base_updated, !empty($request['force']));
			// what the browser was sent is known of the version it loaded: not of one saved after it
			$seen_current = $current !== null && $current['updated'] === $base_updated ? $seen : null;
			$merged = $viewer !== null
				? self::withUnseen($layout, $current, $viewer, $refs, $seen_current)
				: ['layout' => $layout, 'skipped' => []];
			$saved = $this->writeLayout($name, $merged['layout'], $current, $user);
		}
		finally {
			self::unlock($lock);
		}

		return ['name' => $name, 'updated' => $saved['updated'], 'updated_by' => $saved['updated_by'],
			'owner' => $saved['owner']['username'], 'skipped' => $merged['skipped']
		];
	}

	/**
	 * $layout as $viewer may save it over $current (under the lock), and the ids of its entries not saved as sent:
	 * LayoutAccess::mergeHidden(). $refs: LayoutAccess::visibleRefs() of the version read before the lock.
	 */
	private static function withUnseen(array $layout, ?array $current, array $viewer, array $refs, ?array $seen): array {
		// saved by someone else since the read before the lock, with entries that were not checked then: checked now
		// (API reads under the lock, rare); else the entries hidden from this user would count as seen and be lost
		[$ext, $nets] = LayoutAccess::visibleRefs([$layout, $current], $layout['scope'], $viewer, $refs);

		return LayoutAccess::mergeHidden($layout, $current, $viewer['readable'], $ext, $nets, $seen);
	}

	/**
	 * Write $layout as the layout $name, saved by $user over $current (under the lock).
	 *
	 * @return array  the layout with its metadata
	 *
	 * @throws UserError
	 */
	private function writeLayout(string $name, array $layout, ?array $current, array $user): array {
		$layout = self::withMeta($layout, [
			'name' => $name,
			'updated' => max(time(), (int) ($current['updated'] ?? 0) + 1),
			'updated_by' => (string) $user['username'],
			'owner' => self::ownerAfterSave($current, $user)
		]);
		$file = $this->path($name);
		if (!$this->writeFile($file, $layout)) {
			throw $this->dataDir->error(sprintf('cannot write "%s"', $file));
		}
		if (is_file($this->legacyPath($name))) {
			@unlink($this->legacyPath($name));
		}

		return $layout;
	}

	/**
	 * Whether $user may save over $current (null: a new layout): within the limits of layouts, the owner or a Super
	 * admin, and nobody saved after $base_updated (unless $force).
	 *
	 * @throws UserError  code CONFLICT, FORBIDDEN if not the owner
	 */
	private function assertCanSave(string $name, ?array $current, array $user, int $base_updated, bool $force): void {
		if ($current === null && $this->tooManyLayouts($user)) {
			throw new UserError(I18n::t('Too many layouts.'));
		}
		if (!$this->mayChange($name, $current, $user)) {
			throw self::forbidden($current ?? []);
		}
		// ($base_updated 0: a new layout for the browser, made by someone else meanwhile)
		if ($current !== null && !$force && (int) ($current['updated'] ?? 0) !== $base_updated) {
			throw new UserError((string) ($current['updated_by'] ?? ''), UserError::CONFLICT);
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

	/** @throws UserError  code FORBIDDEN if the user is not the owner / Super admin */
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
		), UserError::FORBIDDEN);
	}
}
