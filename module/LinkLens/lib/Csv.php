<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the CSV files of the module (port list, change history, unused ports): UTF-8 with BOM for
 * Excel, headers in the user's language, CRLF line ends, and cells guarded against formulas (as csv_guard() in
 * cli/linklens_cli.py and csvEscape() in linklens.js).
 */

namespace Modules\LinkLens\Lib;

final class Csv {

	/** The BOM and the header line: the English headers of $columns (key => header) in the user's language. */
	public static function header(array $columns): string {
		return "\xEF\xBB\xBF".self::line(array_map(static fn(string $h): string => I18n::t($h), $columns));
	}

	/** One line of the cells, in their order. */
	public static function line(array $cells): string {
		return implode(',', array_map([self::class, 'escape'], $cells))."\r\n";
	}

	/** The header and one line per row ($cells: row => its cells in the order of $columns), written to the output. */
	public static function write(array $columns, iterable $rows, callable $cells): void {
		echo self::header($columns);
		foreach ($rows as $row) {
			echo self::line($cells($row));
		}
	}

	/**
	 * A cell, quoted when needed. Values come from SNMP / LLDP (e.g. a neighbor's sysName): a leading = + - @ (or tab /
	 * CR) would run as a formula in Excel / LibreOffice, and a lone range such as 10-13 would become a date, so such
	 * cells are prefixed with '.
	 */
	public static function escape(string $s): string {
		if ((preg_match('/^[=+\-@\t\r]/', $s) && !preg_match('/^[+-]?\d+(\.\d+)?$/', $s))
				|| preg_match('/^\d{1,4}-\d{1,4}$/', $s)) {
			$s = "'".$s;
		}

		return preg_match('/[",\r\n]/', $s) ? '"'.str_replace('"', '""', $s).'"' : $s;
	}
}
