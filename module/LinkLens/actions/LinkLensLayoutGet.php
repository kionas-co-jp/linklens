<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Access, I18n, LayoutAccess, LayoutSanitizer, LayoutStore};

/**
 * GET: without "name" -> list of layouts, with "name" -> layout JSON. groupids / hostids: the hosts of the map the
 * layout is shown on (the filter of the page): entries about devices not in Zabbix (LLDP / CDP neighbors, devices from
 * the MAC address tables) and subnets (L3 view) that this user cannot see there are not sent. The page saves the
 * layout with the same groupids / hostids and the ids of the entries it was sent (linklens.layout.save: "seen"), so
 * that the entries left out here stay as they are stored.
 */
class LinkLensLayoutGet extends JsonAction {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'name' =>		'string',
			'groupids' =>	'array_id',
			'hostids' =>	'array_id'
		]);
	}

	protected function doAction(): void {
		try {
			$store = new LayoutStore();
			$output = $this->hasInput('name')
				? $this->layoutOutput($store, trim($this->getInput('name')))
				: ['layouts' => array_map([self::class, 'withoutUsers'], $store->list(Access::user()))];
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output);
	}

	/**
	 * One layout as this user may see it: entries bound to hosts the user cannot read are not sent, nor those about
	 * devices not in Zabbix and subnets of the L3 view that only such hosts see; nor the hosts the layout was saved
	 * with (not used by the page).
	 */
	private function layoutOutput(LayoutStore $store, string $name): array {
		$layout = $store->get($name);
		if ($layout === null) {
			return ['error' => ['messages' => [I18n::t('Layout not found.')]]];
		}
		$layout = LayoutAccess::shownTo($layout,
			['groupids' => $this->getInput('groupids', []), 'hostids' => $this->getInput('hostids', [])],
			LayoutAccess::viewer()
		);
		unset($layout['scope']);
		$layout['can_edit'] = LayoutStore::canChange($layout, Access::user());
		$layout['owner'] = LayoutStore::owner($layout)['username'];

		return ['layout' => LayoutSanitizer::forJson(self::withoutUsers($layout))];
	}

	/** For the guest user: the names of the users who saved and own a layout are not sent. */
	private static function withoutUsers(array $layout): array {
		if (Access::isGuest()) {
			$layout['updated_by'] = '';
			$layout['owner'] = '';
		}

		return $layout;
	}
}
