<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Access, PanelDefinition, PanelStore};

/**
 * Save the front panel definition made on the front panel of a host ("panel": the definition as JSON), for the host
 * or for the model of its device (PanelAction).
 */
class LinkLensPanelSave extends PanelAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput(self::TARGET_RULES + [
			'panel' =>	'required|string|not_empty'
		]);
	}

	protected function doAction(): void {
		try {
			$def = PanelDefinition::fromJson($this->getInput('panel'));
			[$kind, $key] = $this->target();
			$output = (new PanelStore())->save($kind, $key, $def, (string) (Access::user()['username'] ?? ''));
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output);
	}
}
