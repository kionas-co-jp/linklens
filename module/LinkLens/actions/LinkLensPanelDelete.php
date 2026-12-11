<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{I18n, PanelStore};

/**
 * Delete the front panel definition of a host, or of the model of its device (PanelAction); the front panel is then
 * drawn with the definition of the model, or automatically.
 */
class LinkLensPanelDelete extends PanelAction {

	protected function checkInput(): bool {
		return $this->validateJsonInput(self::TARGET_RULES);
	}

	protected function doAction(): void {
		try {
			[$kind, $key] = $this->target();
			$output = (new PanelStore())->delete($kind, $key)
				? ['deleted' => true]
				: ['error' => ['messages' => [I18n::t('Cannot delete layout file.')]]];
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output);
	}
}
