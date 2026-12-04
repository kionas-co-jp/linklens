<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.

namespace Modules\LinkLens\Actions;

use Modules\LinkLens\Lib\{Edition, LinkLensViews};

/**
 * Data of the module page, one view per request (see LinkLensViews): view=summary | face | port | list | csv |
 * compare | graph | ports. Read only, so without a CSRF token: GET, or POST when the URL would be too long (the map
 * of a layout with hundreds of lines bound to ports: request() of linklens.js). compare (comparison with a CSV) is Pro
 * only.
 */
class LinkLensData extends JsonAction {

	/** Views of the Pro features: comparison with a CSV. */
	private const PRO_VIEWS = ['compare'];

	protected function init(): void {
		$this->disableCsrfValidation();
	}

	protected function checkInput(): bool {
		return $this->validateJsonInput([
			'groupids' =>	'array_id',
			'hostids' =>	'array_id',
			'view' =>		'in summary,face,port,list,csv,compare,graph,ports',
			'q' =>			'string',
			'page' =>		'int32',
			'size' =>		'int32',
			'focus' =>		'id',
			'physical' =>	'in 0,1',
			'connected' =>	'in 0,1',
			'down' =>		'in 0,1',
			'sort' =>		'in '.implode(',', LinkLensViews::SORT_KEYS),
			'dir' =>		'in 1,-1',
			'all' =>		'in 0,1',
			'bind' =>		'array',
			'mac' =>		'in 0,1',
			'l3' =>			'in 0,1',
			'hostid' =>		'id',
			'ifindex' =>	'int32'
		]);
	}

	protected function doAction(): void {
		$view = $this->getInput('view', 'summary');
		$filter = [
			'q' => $this->getInput('q', ''),
			'physical' => $this->getInput('physical', 1) == 1,
			'connected' => $this->getInput('connected', 0) == 1,
			'down' => $this->getInput('down', 0) == 1
		];
		$sort = $this->hasInput('sort') ? $this->getInput('sort') : null;
		$dir = (int) $this->getInput('dir', 1);

		try {
			if (in_array($view, self::PRO_VIEWS, true)) {
				Edition::requirePro();
			}

			$views = $this->scopeViews();

			if ($view === 'csv') {
				self::startCsv('linklens_');
				$views->csv($filter, $sort, $dir, $this->getInput('all', 0) == 1);
				exit;
			}

			$output = $this->viewData($views, $view, $filter, $sort, $dir);
			$output['generated'] = time();
		}
		catch (\Throwable $e) {
			$output = self::errorOutput($e);
		}

		$this->respondJson($output, self::JSON_DATA);
	}

	/** Data of one view (the views: see LinkLensViews). */
	private function viewData(LinkLensViews $views, string $view, array $filter, ?string $sort, int $dir): array {
		switch ($view) {
			case 'face':
				return $views->face($filter['q'], (int) $this->getInput('page', 0), (int) $this->getInput('size', 25),
					$this->hasInput('focus') ? (string) $this->getInput('focus') : null
				);
			case 'port':
				return $views->port((string) $this->getInput('hostid', 0), (int) $this->getInput('ifindex', 0));
			case 'list':
				return $views->list($filter, $sort, $dir, (int) $this->getInput('page', 0),
					(int) $this->getInput('size', 250)
				);
			case 'compare':
				return $views->compare();
			case 'graph':
				return $views->graph(array_map('strval', (array) $this->getInput('bind', [])),
					['mac' => $this->getInput('mac', 0) == 1, 'l3' => $this->getInput('l3', 0) == 1]
				);
			case 'ports':
				return $views->ports((string) $this->getInput('hostid', 0));
			default:
				return $views->summary();
		}
	}
}
