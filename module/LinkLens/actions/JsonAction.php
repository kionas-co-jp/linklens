<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CController, CControllerResponseData;
use Modules\LinkLens\Lib\{I18n, LinkLensViews, UserError};

/**
 * Base of the actions of the module that answer JSON: an invalid input or an exception is answered as
 * {"error": {"messages": [...]}}. The page itself (LinkLensView) is not one of them.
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

	/**
	 * The answer $output as JSON ($flags: of json_encode()). "<", ">" and "&" are always written as \u003C, \u003E and
	 * \u0026: text of the answer never forms markup, whatever a browser takes the answer for.
	 */
	protected function respondJson(array $output, int $flags = JSON_UNESCAPED_UNICODE): void {
		$this->setResponse(new CControllerResponseData([
			'main_block' => json_encode($output, $flags | JSON_HEX_TAG | JSON_HEX_AMP)
		]));
	}

	/**
	 * The answer of a data action: what $data() returns, with the time it was made ("generated"), or the error of the
	 * exception it throws (errorOutput()). $data may also end the request itself (an answer that is not JSON).
	 */
	protected function respondData(callable $data): void {
		try {
			$output = $data() + ['generated' => time()];
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output, self::JSON_DATA);
	}

	/** The answer for an exception: its message for a UserError, else a generic one (details in the server log). */
	protected static function errorOutput(\Throwable $e): array {
		return ['error' => ['messages' => [UserError::publicMessage($e)]]];
	}

	/** Validation rules of the inputs of the port list (listInput()). */
	protected static function listRules(): array {
		return [
			'q' =>			'string',
			'physical' =>	'in 0,1',
			'connected' =>	'in 0,1',
			'down' =>		'in 0,1',
			'sort' =>		'in '.implode(',', LinkLensViews::SORT_KEYS),
			'dir' =>		'in 1,-1'
		];
	}

	/**
	 * The port list as the page shows it: [filter (q, physical, connected, down; LinkLensViews::list()), sort key
	 * (null: none), direction (1 / -1)].
	 */
	protected function listInput(): array {
		return [
			[
				'q' => $this->getInput('q', ''),
				'physical' => $this->getInput('physical', 1) == 1,
				'connected' => $this->getInput('connected', 0) == 1,
				'down' => $this->getInput('down', 0) == 1
			],
			$this->hasInput('sort') ? $this->getInput('sort') : null,
			(int) $this->getInput('dir', 1)
		];
	}

	/** Views of the host groups / hosts of the request (inputs groupids, hostids). */
	protected function scopeViews(): LinkLensViews {
		return new LinkLensViews($this->getInput('groupids', []), $this->getInput('hostids', []));
	}
}
