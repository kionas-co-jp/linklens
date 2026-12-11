<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\{Access, I18n, PortDetails, UserError};

/**
 * Base of the actions that change a front panel definition (LinkLensPanelSave, LinkLensPanelDelete; POST, CSRF
 * protected). A definition is changed on the front panel of a host ("hostid"), for that host or for the model of its
 * device ("scope"). It changes the front panels every user sees, so the user needs "Create and edit maps" in the role
 * (as for the layouts of the map) and write permission to the host.
 */
abstract class PanelAction extends JsonAction {

	/** Validation rules of the inputs every one of these actions has. */
	protected const TARGET_RULES = [
		'hostid' =>	'required|id',
		'scope' =>	'required|in host,model'
	];

	protected function checkPermissions(): bool {
		return parent::checkPermissions()
			&& $this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS);
	}

	/**
	 * What the definition of the request is for: ['host', hostid], or with the scope "model" ['model', the model of
	 * the device of the host]. Write permission to the host is needed for the definition of the model too, which the
	 * other devices of the model are drawn with: whoever may change a device of the model may change it.
	 *
	 * @throws UserError  when the user has no write permission to the host, or the model of its device is not known
	 */
	protected function target(): array {
		$hostid = (string) $this->getInput('hostid');
		if (!Access::writableHosts([$hostid])) {
			// the text of Zabbix (in the language of the user), as its API answers
			throw new UserError(_('No permissions to referred object or it does not exist!'));
		}
		if ($this->getInput('scope') !== 'model') {
			return ['host', $hostid];
		}
		$model = (string) ((PortDetails::tables([$hostid])[$hostid]['device'] ?? [])['model'] ?? '');
		if ($model === '') {
			throw new UserError(I18n::t('Not found'));
		}

		return ['model', $model];
	}
}
