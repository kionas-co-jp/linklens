<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the directory of the files the module keeps (LayoutStore::configuredDir()): the shared
 * layouts (LayoutStore), the front panel definitions (PanelStore) and, in LinkLens Pro, the registry of the new
 * devices. Made when missing, writable by the web server only, not served.
 *
 * Every file of the directory is a .php file whose first line is GUARD, so that a direct request of one answers 404
 * instead of its content.
 */

namespace Modules\LinkLens\Lib;

final class DataDir {

	/** The first line of every file of the directory. */
	public const GUARD = "<?php http_response_code(404); exit; ?>\n";
	/** The directory and its files: the web server's user and group only. */
	public const DIR_MODE = 0770;
	public const FILE_MODE = 0660;

	private string $dir;

	public function __construct(string $dir) {
		$this->dir = $dir;
	}

	/** The directory, made when missing, writable, denied by Apache (.htaccess). @throws UserError */
	public function ensure(): void {
		if (!is_dir($this->dir) && !@mkdir($this->dir, self::DIR_MODE, true)) {
			throw $this->error('cannot create the directory');
		}
		if (!is_writable($this->dir)) {
			throw $this->error('the directory is not writable by the web server user');
		}
		if (!is_file($this->dir.'/.htaccess')) {
			@file_put_contents($this->dir.'/.htaccess', "Require all denied\n");
		}
	}

	/**
	 * Exception for a problem of the directory or of one of its files: details (path) to the server log, a generic
	 * text to the user.
	 */
	public function error(string $detail): UserError {
		error_log('LinkLens: layout directory "'.$this->dir.'": '.$detail);

		return new UserError(I18n::t('The layout directory is not writable by the web server. See the web server error log.'));
	}
}
