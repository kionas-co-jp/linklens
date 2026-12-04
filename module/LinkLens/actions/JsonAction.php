<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CController, CControllerResponseData;
use Modules\LinkLens\Lib\{I18n, LinkLensViews, UserError};

/**
 * Base of the actions of the module that answer JSON (some also CSV): an invalid input or an exception is answered
 * as {"error": {"messages": [...]}}, a CSV is streamed. The page itself (LinkLensView) is not one of them.
 */
abstract class JsonAction extends CController {

	/** Flags of the data actions: a value that cannot be encoded (invalid UTF-8 from a device) does not lose the rest. */
	protected const JSON_DATA = JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR;

	/** validateInput($rules); an invalid input is answered with the error "Invalid input.". */
	protected function validateJsonInput(array $rules): bool {
		$ret = $this->validateInput($rules);

		if (!$ret) {
			$this->respondJson(['error' => ['messages' => [I18n::t('Invalid input.')]]], 0);
		}

		return $ret;
	}

	/** Any Zabbix user; actions that change something check the role besides. */
	protected function checkPermissions(): bool {
		return $this->getUserType() >= USER_TYPE_ZABBIX_USER;
	}

	protected function respondJson(array $output, int $flags = JSON_UNESCAPED_UNICODE): void {
		$this->setResponse(new CControllerResponseData(['main_block' => json_encode($output, $flags)]));
	}

	/** The answer for an exception: its message for a UserError, else a generic one (details in the server log). */
	protected static function errorOutput(\Throwable $e): array {
		return ['error' => ['messages' => [UserError::publicMessage($e)]]];
	}

	/** Views of the host groups / hosts of the request (inputs groupids, hostids). */
	protected function scopeViews(): LinkLensViews {
		return new LinkLensViews($this->getInput('groupids', []), $this->getInput('hostids', []));
	}

	/** Headers of a CSV download named <prefix>YYYYmmdd_His.csv; what is written from now on goes to the client. */
	protected static function startCsv(string $prefix): void {
		header('Content-Type: text/csv; charset=utf-8');
		header('Content-Disposition: attachment; filename="'.$prefix.date('Ymd_His').'.csv"');
		header('Cache-Control: no-store');
		self::unbufferOutput();
	}

	/**
	 * Send what is written from now on straight to the client. The session handler of Zabbix (CCookieSession) keeps
	 * the whole response in an output buffer until the session closes, so a CSV of every port would otherwise sit in
	 * memory (twice, when it is flushed) and could exceed memory_limit with hundreds of thousands of ports. Closing
	 * the session first still sends its cookie (no output yet) and flushes that buffer; the remaining buffers
	 * (output_buffering) are flushed too. The CSV is then written row by row, in constant memory.
	 */
	private static function unbufferOutput(): void {
		if (session_status() === PHP_SESSION_ACTIVE) {
			session_write_close();
		}
		while (ob_get_level() > 0 && ob_end_flush()) {
		}
	}
}
