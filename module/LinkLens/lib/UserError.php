<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - an error whose message is meant for the user (translated, no internal details).
 * Any other exception is reported to the browser as a generic message and logged on the server (see logError()).
 */

namespace Modules\LinkLens\Lib;

use Exception, Throwable;

class UserError extends Exception {

	/** Codes of the errors a browser handles in a way of its own: not allowed to the user; changed by somebody else. */
	public const FORBIDDEN = 403;
	public const CONFLICT = 409;

	/** Message for the browser: own messages as is, anything else generic (details go to the web server log). */
	public static function publicMessage(Throwable $e): string {
		if ($e instanceof self) {
			return $e->getMessage();
		}
		self::logError($e);

		return I18n::t('An internal error occurred. See the web server error log.');
	}

	public static function logError(Throwable $e): void {
		error_log(sprintf('LinkLens: %s: %s in %s:%d', get_class($e), $e->getMessage(), $e->getFile(), $e->getLine()));
	}
}
