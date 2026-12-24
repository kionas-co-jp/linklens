<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use CRoleHelper;
use Modules\LinkLens\Lib\LinkLensViews;

/**
 * Data of the module page, one view per request (see LinkLensViews): view=summary | face | port | list | graph | ports.
 * Read only, so without a CSRF token: GET, or POST when the URL would be too long (the map of a layout with hundreds of
 * lines bound to ports: request() of linklens.js).
 */
class LinkLensData extends JsonAction {

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'view' =>		'in summary,face,port,list,graph,ports',
			'page' =>		'int32',
			'size' =>		'int32',
			'focus' =>		'id',
			'bind' =>		'array',
			'mac' =>		'in 0,1',
			'l3' =>			'in 0,1',
			'hostid' =>		'id',
			'ifindex' =>	'int32'
		] + self::listRules());
	}

	protected function doAction(): void {
		$view = $this->getInput('view', 'summary');
		[$filter, $sort, $dir] = $this->listInput();

		$this->respondData(function () use ($view, $filter, $sort, $dir): array {
			return $this->viewData($this->scopeViews(), $view, $filter, $sort, $dir);
		});
	}

	/** Data of one view (the views: see LinkLensViews). */
	private function viewData(LinkLensViews $views, string $view, array $filter, ?string $sort, int $dir): array {
		switch ($view) {
			case 'face':
				return $views->face($filter['q'], (int) $this->getInput('page', 0),
					(int) $this->getInput('size', LinkLensViews::FACE_PAGE_SIZE), $this->hasInput('focus') ? (string) $this->getInput('focus') : null,
					// who may change the front panel definitions (linklens.panel.save): told which hosts they can
					$this->checkAccess(CRoleHelper::ACTIONS_EDIT_MAPS)
				);
			case 'port':
				return $views->port((string) $this->getInput('hostid', 0), (int) $this->getInput('ifindex', 0));
			case 'list':
				return $views->list($filter, $sort, $dir, (int) $this->getInput('page', 0),
					(int) $this->getInput('size', LinkLensViews::LIST_PAGE_SIZE)
				);
			case 'graph':
				// "<hostid>:<ifindex>" of the lines drawn by hand (at most as many as a layout holds)
				$bind = array_slice(array_values(array_filter((array) $this->getInput('bind', []),
					static fn($b): bool => is_string($b) && preg_match('/^\d{1,20}:\d{1,20}$/D', $b) === 1
				)), 0, 2000);

				return $views->graph($bind,
					['mac' => $this->getInput('mac', 0) == 1, 'l3' => $this->getInput('l3', 0) == 1]
				);
			case 'ports':
				return $views->ports((string) $this->getInput('hostid', 0));
			default:
				return $views->summary();
		}
	}
}
