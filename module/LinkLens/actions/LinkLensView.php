<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Edition, I18n};
use API, CController, CControllerResponseData, CControllerResponseFatal, CCsrfTokenHelper, CProfile, CRoleHelper;

class LinkLensView extends CController {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		$fields = [
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'filter_set' =>	'in 1',
			'filter_rst' =>	'in 1'
		];

		$ret = $this->validateInput($fields);

		if (!$ret) {
			$this->setResponse(new CControllerResponseFatal());
		}

		return $ret;
	}

	protected function checkPermissions(): bool {
		return $this->getUserType() >= USER_TYPE_ZABBIX_USER;
	}

	protected function doAction(): void {
		[$ms_groups, $ms_hosts] = $this->filter();
		$response = new CControllerResponseData([
			'groupids' => array_column($ms_groups, 'id'),
			'hostids' => array_column($ms_hosts, 'id'),
			'ms_groups' => $ms_groups,
			'ms_hosts' => $ms_hosts,
			'edition' => Edition::name(),
			'pro_url' => Edition::proUrl(I18n::zabbixLocale()),
			'can_edit_maps' => $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS),
			// registration of the neighbors found along LLDP / CDP: users who may edit hosts
			'can_edit_hosts' => $this->getUserType() >= USER_TYPE_ZABBIX_ADMIN
				&& $this->checkAccess(CRoleHelper::UI_CONFIGURATION_HOSTS),
			// front panel definitions (how the ports of a model or a host are arranged): as the layouts of the map,
			// users whose role allows "Create and edit maps", on the hosts they have write permission to ("editable"
			// of the hosts of the Front panel view)
			'can_edit_panels' => $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS),
			'lang' => I18n::zabbixLocale(),
			'i18n' => I18n::browserCatalogs(),
			'csrf_tokens' => self::csrfTokens()
		]);
		$response->setTitle(I18n::t('Port map'));
		$this->setResponse($response);
	}

	/**
	 * The host groups and hosts of the filter of the page, as the multiselects show them: [[['id', 'name'], ...],
	 * [['id', 'name'], ...]]. The filter is kept in the profile of the user (filter_set), or cleared (filter_rst).
	 */
	private function filter(): array {
		if ($this->hasInput('filter_set')) {
			CProfile::updateArray('web.linklens.filter.groupids', $this->getInput('groupids', []), PROFILE_TYPE_ID);
			CProfile::updateArray('web.linklens.filter.hostids', $this->getInput('hostids', []), PROFILE_TYPE_ID);
		}
		elseif ($this->hasInput('filter_rst')) {
			CProfile::deleteIdx('web.linklens.filter.groupids');
			CProfile::deleteIdx('web.linklens.filter.hostids');
		}

		$groupids = CProfile::getArray('web.linklens.filter.groupids', []);
		$hostids = CProfile::getArray('web.linklens.filter.hostids', []);

		$ms_groups = [];
		if ($groupids) {
			foreach (API::HostGroup()->get(['output' => ['groupid', 'name'], 'groupids' => $groupids]) as $group) {
				$ms_groups[] = ['id' => $group['groupid'], 'name' => $group['name']];
			}
		}
		$ms_hosts = [];
		if ($hostids) {
			foreach (API::Host()->get(['output' => ['hostid', 'name'], 'hostids' => $hostids]) as $host) {
				$ms_hosts[] = ['id' => $host['hostid'], 'name' => $host['name']];
			}
		}

		return [$ms_groups, $ms_hosts];
	}

	/** Tokens of the actions that change something (the free edition has no Zabbix map generation). */
	private static function csrfTokens(): array {
		return [
			'linklens.layout.save' => CCsrfTokenHelper::get('linklens.layout.save'),
			'linklens.layout.delete' => CCsrfTokenHelper::get('linklens.layout.delete'),
			'linklens.register' => CCsrfTokenHelper::get('linklens.register'),
			'linklens.panel.save' => CCsrfTokenHelper::get('linklens.panel.save'),
			'linklens.panel.delete' => CCsrfTokenHelper::get('linklens.panel.delete')
		] + (Edition::PRO
			? ['linklens.sysmap.generate' => CCsrfTokenHelper::get('linklens.sysmap.generate'),
				'linklens.newdevices.ack' => CCsrfTokenHelper::get('linklens.newdevices.ack'),
				'linklens.history.ack' => CCsrfTokenHelper::get('linklens.history.ack')
			]
			: []
		);
	}
}
