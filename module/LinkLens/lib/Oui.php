<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the vendor of a MAC address, from the listings of the IEEE Registration Authority
 * (oui/oui.txt, written by tools/build_oui.py: "<prefix>\t<vendor>" lines sorted by the prefix of 6, 7 or 9 hex digits).
 * The prefix is found by a binary search in the file, the longest one first (MA-S / IAB, MA-M, MA-L): nothing is loaded
 * as a whole. A locally administered address (the second bit of its first octet: random addresses of phones and
 * laptops, virtual machines, containers) has no vendor. Mirrors class Oui of cli/linklens_cli.py.
 */

namespace Modules\LinkLens\Lib;

final class Oui {

	private const FILE = __DIR__.'/../oui/oui.txt';
	/** The lengths of the prefixes of the listings, the longest first: MA-S and IAB, MA-M, MA-L. */
	private const PREFIXES = [9, 7, 6];
	/** Vendors looked up in a request, kept for the next addresses. */
	private const CACHE_MAX = 4096;

	/** @var resource|false|null  the file, false when it cannot be read */
	private static $file = null;
	private static int $size = 0;
	private static int $start = 0;
	private static array $cache = [];

	/** Whether a MAC address (12 hex digits) is locally administered: no vendor is assigned. */
	public static function isLocal(string $hex): bool {
		return strlen($hex) === 12 && ctype_xdigit($hex) && (hexdec(substr($hex, 0, 2)) & 0x02) !== 0;
	}

	/**
	 * The vendor of a MAC address in any notation ("00:1b:21:..", "001b.21..", ...): '' when it is not assigned, not
	 * listed, locally administered, a group address or not an address.
	 */
	public static function vendor(string $mac): string {
		$hex = strtoupper(MacTables::macHex($mac));
		if ($hex === '' || self::isLocal($hex) || (hexdec(substr($hex, 0, 2)) & 0x01) !== 0) {
			return '';
		}
		$key = substr($hex, 0, 9);
		if (array_key_exists($key, self::$cache)) {
			return self::$cache[$key];
		}
		$vendor = '';
		foreach (self::PREFIXES as $n) {
			$found = self::find(substr($hex, 0, $n));
			if ($found !== null) {
				$vendor = $found;
				break;
			}
		}
		if (count(self::$cache) >= self::CACHE_MAX) {
			self::$cache = [];
		}

		return self::$cache[$key] = $vendor;
	}

	/**
	 * What the page shows for the vendor of an address: the vendor, or "Locally administered" for such an address
	 * ('' when not known).
	 */
	public static function label(string $mac): string {
		$hex = MacTables::macHex($mac);
		if ($hex !== '' && self::isLocal($hex) && (hexdec(substr($hex, 0, 2)) & 0x01) === 0) {
			return I18n::t('Locally administered');
		}

		return $hex === '' ? '' : self::vendor($hex);
	}

	/** The vendor of a prefix in the file, null when it is not there. */
	private static function find(string $key): ?string {
		$fh = self::open();
		if ($fh === false) {
			return null;
		}
		// the line that starts with $key starts in [lo, hi)
		[$lo, $hi] = [self::$start, self::$size];
		while ($lo < $hi) {
			$mid = ($lo + $hi) >> 1;
			fseek($fh, $mid > self::$start ? $mid - 1 : $mid);
			if ($mid > self::$start) {
				fgets($fh);	// the rest of the line at $mid - 1: the next line starts at or after $mid
			}
			$pos = ftell($fh);
			$line = $pos < $hi ? fgets($fh) : false;
			if ($line === false) {
				$hi = $mid;
				continue;
			}
			[$prefix, $name] = array_pad(explode("\t", rtrim($line, "\r\n"), 2), 2, '');
			$cmp = strcmp($prefix, $key);
			if ($cmp === 0) {
				return $name;
			}
			if ($cmp < 0) {
				$lo = $pos + strlen($line);
			}
			else {
				$hi = $mid;
			}
		}

		return null;
	}

	/** The file, its data after the comment lines; false when it cannot be read. */
	private static function open() {
		if (self::$file === null) {
			$fh = @fopen(self::FILE, 'rb');
			self::$file = $fh === false ? false : $fh;
			if ($fh !== false) {
				self::$size = (int) fstat($fh)['size'];
				while (($line = fgets($fh)) !== false && $line !== '' && $line[0] === '#') {
					self::$start = ftell($fh);
				}
			}
		}

		return self::$file;
	}
}
