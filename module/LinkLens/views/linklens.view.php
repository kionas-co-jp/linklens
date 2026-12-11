<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/**
 * @var CView $this
 * @var array $data
 */

$filter_form = (new CForm('get'))
	->setName('linklens_filter')
	->addVar('action', 'linklens.view')
	->addVar('filter_set', '1');

$filter_form->addItem(
	(new CDiv([
		(new CDiv([
			new CLabel(_('Host groups'), 'groupids__ms'),
			(new CMultiSelect([
				'name' => 'groupids[]',
				'object_name' => 'hostGroup',
				'data' => $data['ms_groups'],
				'popup' => [
					'parameters' => [
						'srctbl' => 'host_groups',
						'srcfld1' => 'groupid',
						'dstfrm' => 'linklens_filter',
						'dstfld1' => 'groupids_',
						'with_hosts' => true,
						'enrich_parent_groups' => true
					]
				]
			]))->setWidth(ZBX_TEXTAREA_FILTER_STANDARD_WIDTH)
		]))->addClass('pm-filter-field'),
		(new CDiv([
			new CLabel(_('Hosts'), 'hostids__ms'),
			(new CMultiSelect([
				'name' => 'hostids[]',
				'object_name' => 'hosts',
				'data' => $data['ms_hosts'],
				'popup' => [
					'filter_preselect' => [
						'id' => 'groupids_',
						'submit_as' => 'groupid'
					],
					'parameters' => [
						'srctbl' => 'hosts',
						'srcfld1' => 'hostid',
						'dstfrm' => 'linklens_filter',
						'dstfld1' => 'hostids_'
					]
				]
			]))->setWidth(ZBX_TEXTAREA_FILTER_STANDARD_WIDTH)
		]))->addClass('pm-filter-field'),
		(new CDiv([
			// empty label: keeps the buttons on the first input line when a multiselect grows
			(new CSpan(NBSP()))
				->addClass('pm-filter-label-spacer')
				->setAttribute('aria-hidden', 'true'),
			(new CDiv([
				// unnamed: a named submit button would add its (translated) caption to the URL ("filter_apply=Apply");
				// the hidden filter_set=1 marks the request as a filter update
				new CSubmitButton(_('Apply')),
				(new CRedirectButton(_('Reset'),
					(new CUrl('zabbix.php'))
						->setArgument('action', 'linklens.view')
						->setArgument('filter_rst', 1)
						->getUrl()
				))->addClass(ZBX_STYLE_BTN_ALT)
			]))->addClass('pm-filter-buttons')
		]))->addClass('pm-filter-field')
	]))->addClass('pm-filter')
);

$app = (new CDiv())
	->setId('linklens-app')
	->addClass('pm-app');

(new CHtmlPage())
	->setTitle(\Modules\LinkLens\Lib\I18n::t('Port map'))
	->addItem($filter_form)
	->addItem($app)
	->show();

$config = [
	'groupids' => $data['groupids'],
	'hostids' => $data['hostids'],
	'edition' => $data['edition'],
	'pro_url' => $data['pro_url'],
	'can_edit_maps' => $data['can_edit_maps'],
	'can_edit_hosts' => $data['can_edit_hosts'],
	'can_edit_panels' => $data['can_edit_panels'],
	'csrf_field' => CCsrfTokenHelper::CSRF_TOKEN_NAME,
	'csrf_tokens' => $data['csrf_tokens'],
	'lang' => $data['lang'],
	'i18n' => $data['i18n'],
	'can_edit_layout' => $data['can_edit_maps'],
	'scope_label' => implode(', ', array_column($data['ms_groups'] ?: $data['ms_hosts'], 'name'))
];

// JSON_HEX_*: host / group names end up inside <script>; never let them form "</script>" or "<!--"
(new CScriptTag('LinkLens.init(document.getElementById("linklens-app"), '.
	json_encode($config, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT).');'
))
	->setOnDocumentReady()
	->show();
