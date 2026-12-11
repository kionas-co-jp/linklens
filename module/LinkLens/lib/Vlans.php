<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - VLAN lists of the port tables: the VLANs of a host, VLAN ranges ("1-9,11-200") as spans and
 * lists. Logic mirrors cli/linklens_cli.py (host_vlans(), vlan_spans()).
 */

namespace Modules\LinkLens\Lib;


class Vlans {

	/** highest VLAN ID; also the ranges read of a list of VLANs (a port cannot list more) */
	public const MAX = 4094;

	/**
	 * VLANs of the shown ports of a host (PVID and tagged VLANs) as ranges ("1,10-20,99"), null when the host has no
	 * VLAN data. VLAN IDs from 1 to MAX; the ranges are merged, not listed ID by ID (the port table is data of the
	 * device: its size must not decide the memory used). As host_vlans() of cli/linklens_cli.py.
	 */
	public static function ofPorts(array $ports): ?string {
		$spans = [];
		$known = false;
		foreach ($ports as $port) {
			if (empty($port['show'])) {
				continue;
			}
			$pvid = $port['pvid'] ?? null;
			if ($pvid !== null) {
				$known = true;
				if (is_scalar($pvid) && (int) $pvid >= 1 && (int) $pvid <= self::MAX) {
					$spans[] = [(int) $pvid, (int) $pvid];
				}
			}
			$tagged = $port['tagged_vlans'] ?? null;
			if ($tagged !== null) {
				$known = true;
				if (is_string($tagged) || is_int($tagged)) {
					$spans = array_merge($spans, self::spans((string) $tagged));
				}
			}
		}
		if (!$known) {
			return null;
		}

		return implode(',', array_map(static fn(array $span): string => $span[0] === $span[1]
			? (string) $span[0]
			: $span[0].'-'.$span[1],
			self::mergeSpans($spans)
		));
	}

	/**
	 * Ranges of VLAN IDs as the template writes them ("10,20,30-40") as spans [[from, to], ...] in ascending order
	 * that neither overlap nor touch, within 1 to MAX. At most MAX ranges are read.
	 */
	public static function spans(string $ranges): array {
		$spans = [];
		foreach (array_slice(explode(',', $ranges, self::MAX + 1), 0, self::MAX) as $r) {
			if (preg_match('/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/', $r, $m)) {
				$from = max(1, (int) $m[1]);
				$to = min(isset($m[2]) && $m[2] !== '' ? (int) $m[2] : (int) $m[1], self::MAX);
				if ($from <= $to) {
					$spans[] = [$from, $to];
				}
			}
		}

		return self::mergeSpans($spans);
	}

	/** Spans [[from, to], ...] in ascending order, those that overlap or touch as one. */
	private static function mergeSpans(array $spans): array {
		sort($spans);
		$out = [];
		$last = -1;
		foreach ($spans as [$from, $to]) {
			if ($last >= 0 && $from <= $out[$last][1] + 1) {
				$out[$last][1] = max($out[$last][1], $to);
			}
			else {
				$out[++$last] = [$from, $to];
			}
		}

		return $out;
	}

	/** VLAN IDs of ranges as the template writes them ("10,20,30-40"): each once, ascending, from 1 to MAX. */
	public static function ids(string $ranges): array {
		$out = [];
		foreach (self::spans($ranges) as [$from, $to]) {
			for ($v = $from; $v <= $to; $v++) {
				$out[] = $v;
			}
		}

		return $out;
	}

	/** VLAN names of a host (port table, template 7.0-10): VLAN ID => name, at most 32 characters each. */
	public static function names($local): array {
		$out = [];
		$names = is_array($local) ? ($local['vlans'] ?? null) : null;
		foreach (is_array($names) ? $names : [] as $vid => $name) {
			if (ctype_digit((string) $vid) && is_string($name) && $name !== '') {
				$out[(string) $vid] = mb_substr($name, 0, 32);
			}
		}

		return $out;
	}
}
