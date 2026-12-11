<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - pages of the lists of the module page (front panel, port list, change history, unused
 * ports): the page size is one of the sizes offered, the page within the pages there are.
 */

namespace Modules\LinkLens\Lib;

final class Paging {

	/** $size when it is one of $sizes, else $default. */
	public static function size(int $size, array $sizes, int $default): int {
		return in_array($size, $sizes, true) ? $size : $default;
	}

	/** The last page of $total items (0 when there are none). */
	public static function last(int $total, int $size): int {
		return max(0, intdiv($total - 1, $size));
	}

	/** $page within the pages of $total items. */
	public static function clamp(int $page, int $total, int $size): int {
		return max(0, min($page, self::last($total, $size)));
	}

	/**
	 * One page of $rows: ['rows' => the rows of the page, 'total' => count($rows), 'page' => the page shown,
	 * 'size' => the page size ($size when it is one of $sizes, else $default)].
	 */
	public static function of(array $rows, int $page, int $size, array $sizes, int $default): array {
		$size = self::size($size, $sizes, $default);
		$page = self::clamp($page, count($rows), $size);

		return ['rows' => array_slice($rows, $page * $size, $size), 'total' => count($rows), 'page' => $page,
			'size' => $size
		];
	}
}
