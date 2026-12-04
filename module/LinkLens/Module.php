<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens;

use APP, CMenuItem;
use Modules\LinkLens\Lib\I18n;
use Zabbix\Core\CModule;

class Module extends CModule {

	public function init(): void {
		$item = (new CMenuItem(I18n::t('Port map')))->setAction('linklens.view');
		$monitoring = APP::Component()->get('menu.main')->find(_('Monitoring'));

		if ($monitoring !== null && $monitoring->hasSubMenu()) {
			$monitoring->getSubMenu()->insertAfter(_('Maps'), $item);
		}
		else {
			APP::Component()->get('menu.main')->add($item);
		}
	}
}
