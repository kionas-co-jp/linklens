<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - front panel definitions stored as files: how the ports of a device are arranged on its
 * front panel (PanelDefinition). One per model (every device of the model) or per host; the one of the host comes
 * first.
 *
 * Files in the directory of the shared layouts (LayoutStore::configuredDir()): "panel_<hash>.php", a PHP guard line
 * (as the layout files: a direct request answers 404) and one line of JSON:
 *   {"linklens_panel": 1, "kind": "model" | "host", "key": model | hostid, "updated": time, "updated_by": user name,
 *    "def": definition}
 * The JSON is written with "<" and ">" escaped, so text of a definition never forms a PHP tag in the file.
 *
 * Every user sees the front panels as defined. Who may save and delete a definition: actions/PanelAction.php.
 */

namespace Modules\LinkLens\Lib;

class PanelStore {

	/** A definition file, at most: a larger one is neither written nor read. */
	public const MAX_BYTES = 262144;
	/** Definition files at most (one per model and per host with a definition of its own). */
	public const MAX_PANELS = 5000;

	/** "<" / ">" as \u003C / \u003E: a port name never forms "<?php" or "<?" in the guarded .php file. */
	private const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG;

	private string $dir;
	private DataDir $dataDir;

	public function __construct(?string $dir = null) {
		$this->dir = rtrim($dir ?? LayoutStore::configuredDir(), '/');
		$this->dataDir = new DataDir($this->dir);
	}

	/** The file of the definition of a model ($kind "model", $key its name) or of a host ("host", its hostid). */
	private function file(string $kind, string $key): string {
		return $this->dir.'/panel_'.substr(sha1($kind."\n".$key), 0, 20).'.php';
	}

	/**
	 * The definition of a model or a host, null without one: also when its file is not a definition file of this
	 * model or host, or does not hold a definition (PanelDefinition::clean()).
	 */
	public function panelOf(string $kind, string $key): ?array {
		$file = $this->file($kind, $key);
		if ($key === '' || !is_file($file)) {
			return null;
		}
		$raw = @file_get_contents($file, false, null, 0, self::MAX_BYTES + 1);
		if ($raw === false || strlen($raw) > self::MAX_BYTES || strncmp($raw, DataDir::GUARD, strlen(DataDir::GUARD)) !== 0) {
			return null;
		}
		$data = json_decode(substr($raw, strlen(DataDir::GUARD)), true);
		// the file of another model or host whose hash begins the same is not this one
		if (!is_array($data) || empty($data['linklens_panel']) || ($data['kind'] ?? null) !== $kind
				|| !is_scalar($data['key'] ?? null) || (string) $data['key'] !== $key) {
			return null;
		}

		return PanelDefinition::clean($data['def'] ?? null);
	}

	/**
	 * The definitions the front panels of hosts are drawn with.
	 *
	 * @param array $models  hostid => model of the device ('' when not known)
	 *
	 * @return array  hostid => ['source' => 'host' | 'model', 'def' => definition], only the hosts with one
	 */
	public function ofHosts(array $models): array {
		if (!is_dir($this->dir)) {
			return [];
		}
		$out = [];
		$by_model = [];
		foreach ($models as $hostid => $model) {
			$model = (string) $model;
			$def = $this->panelOf('host', (string) $hostid);
			$source = 'host';
			if ($def === null && $model !== '') {
				if (!array_key_exists($model, $by_model)) {
					$by_model[$model] = $this->panelOf('model', $model);
				}
				$def = $by_model[$model];
				$source = 'model';
			}
			if ($def !== null) {
				$out[$hostid] = ['source' => $source, 'def' => $def];
			}
		}

		return $out;
	}

	/**
	 * Save the definition of a model ($kind "model", $key its name) or of a host ("host", its hostid).
	 *
	 * @param array  $def       a definition of PanelDefinition
	 * @param string $username  who saves it
	 *
	 * @throws UserError  when the directory cannot be written or holds too many definitions, or the definition is
	 *                    too large for a file
	 */
	public function save(string $kind, string $key, array $def, string $username): array {
		$this->dataDir->ensure();
		$file = $this->file($kind, $key);
		if (!is_file($file) && $this->fileCount() >= self::MAX_PANELS) {
			throw new UserError(I18n::t('Too many layouts.'));
		}
		$updated = time();
		$json = json_encode(['linklens_panel' => 1, 'kind' => $kind, 'key' => $key, 'updated' => $updated,
			'updated_by' => $username, 'def' => $def
		], self::JSON_FLAGS);
		$content = DataDir::GUARD.$json."\n";
		// what is written can be read again: not text that JSON cannot hold (a model name that is not UTF-8), and
		// not more than panelOf() reads (port names of "<", which are written as six characters each)
		if ($json === false || strlen($content) > self::MAX_BYTES) {
			throw new UserError(I18n::t('Invalid input.'));
		}
		$tmp = $this->dir.'/.tmp_'.bin2hex(random_bytes(8)).'.php';
		// a short write (disk full) returns fewer bytes, not false: never rename a truncated file over the definition.
		// The mode before the rename: the definition is never readable by others under its name
		if (@file_put_contents($tmp, $content) !== strlen($content) || !@chmod($tmp, DataDir::FILE_MODE)
				|| !@rename($tmp, $file)) {
			@unlink($tmp);
			throw $this->dataDir->error(sprintf('cannot write "%s"', $file));
		}

		return ['saved' => true, 'source' => $kind, 'updated' => $updated];
	}

	/**
	 * The number of definition files. The names of the directory are matched, not a pattern with its path (glob()):
	 * a configured path can hold "[", "*" or "?".
	 */
	private function fileCount(): int {
		return count(array_filter(@scandir($this->dir) ?: [],
			static fn(string $name): bool => fnmatch('panel_*.php', $name)
		));
	}

	/** Delete the definition of a model or a host; true also when there was none. */
	public function delete(string $kind, string $key): bool {
		$file = $this->file($kind, $key);

		return !is_file($file) || @unlink($file);
	}
}
