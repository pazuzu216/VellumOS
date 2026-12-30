(function (global) {
    'use strict';

    var modules = global.VellumWindowModules = global.VellumWindowModules || {};

    function priorityLabel(value) {
        if (value === 'low') return 'Low';
        if (value === 'high') return 'High';
        return 'Normal';
    }

    function actionLabel(value) {
        if (value === 'throttle') return 'Slow updates';
        if (value === 'suspend') return 'Suspend';
        if (value === 'stop') return 'Stop';
        return 'Notify';
    }

    function modeLabel(row) {
        var mode = row && row.resourceControlMode || 'normal';
        if (mode === 'throttled') return 'Slowed x' + (row.resourceThrottleMultiplier || 4);
        if (mode === 'suspended') return 'Suspended';
        if (mode === 'stopping') return 'Stopping';
        if (mode === 'stopped') return 'Stopped';
        return 'Running';
    }

    function option(value, selected, label, escapeAttr, escapeHtml) {
        return '<option value="' + escapeAttr(value) + '"' + (value === selected ? ' selected' : '') + '>' +
            escapeHtml(label) + '</option>';
    }

    function render(rows, selectedInstanceId, ui) {
        rows = Array.isArray(rows) ? rows : [];
        ui = ui || {};
        var escapeHtml = ui.escapeHtml;
        var escapeAttr = ui.escapeAttr;
        var renderIcon = ui.renderIcon;
        var appRows = rows.filter(function (row) { return row.closeType === 'apphost'; });
        if (!appRows.length) return { html: '', selectedInstanceId: '' };
        var selected = appRows.find(function (row) { return row.id === selectedInstanceId; }) || appRows[0];
        var status = selected.resourceSharedPressure
            ? 'Shared pressure'
            : selected.resourceOverBudget
            ? 'Over budget'
            : selected.resourcePolicyConfigured && !selected.resourceLastSampleAt
            ? 'Waiting for sample'
            : selected.resourcePolicyConfigured
            ? 'Within budget'
            : 'Defaults';
        var statusClass = selected.resourceSharedPressure
            ? 'shared'
            : selected.resourceOverBudget ? 'over' : 'normal';
        var supported = selected.resourceControlSupported === false
            ? '<span class="tm-resource-runtime unsupported">Legacy runtime</span>'
            : selected.resourceControlSupported === true
            ? '<span class="tm-resource-runtime supported">Control ready</span>'
            : '<span class="tm-resource-runtime">Waiting for app</span>';
        var cpuBudget = Number(selected.resourceCpuBudgetPercent);
        var memoryBudget = Number(selected.resourceMemoryBudgetMb);
        var multiplier = Number(selected.resourceThrottleMultiplier) || 4;
        var action = selected.resourceLimitAction || 'notify';
        var priority = selected.resourcePriority || 'normal';
        var reason = selected.resourceControlReason
            ? '<span class="tm-resource-reason" title="' + escapeAttr(selected.resourceControlReason) + '">' +
                escapeHtml(selected.resourceControlReason) + '</span>'
            : '';
        var html = '<section class="tm-resource-control" data-tm-resource-instance="' + escapeAttr(selected.id) + '" ' +
            'data-tm-resource-app="' + escapeAttr(selected.appId || '') + '">' +
            '<div class="tm-resource-control-head">' +
                '<div class="tm-resource-title"><strong>' + escapeHtml(selected.name) + '</strong>' +
                    '<span class="tm-resource-mode">' + escapeHtml(modeLabel(selected)) + '</span>' +
                    '<span class="tm-resource-budget-status ' + statusClass + '">' + escapeHtml(status) + '</span>' +
                    supported + '</div>' +
                reason +
            '</div>' +
            '<div class="tm-resource-settings">' +
                '<label><span>Priority</span><select data-tm-resource-policy="priority">' +
                    option('low', priority, 'Low', escapeAttr, escapeHtml) +
                    option('normal', priority, 'Normal', escapeAttr, escapeHtml) +
                    option('high', priority, 'High', escapeAttr, escapeHtml) +
                '</select></label>' +
                '<label><span>CPU-ish limit</span><span class="tm-resource-number">' +
                    '<input type="number" min="0" max="100" step="1" value="' + escapeAttr(cpuBudget) + '" data-tm-resource-policy="cpuBudgetPercent">' +
                    '<span>%</span></span></label>' +
                '<label><span>Memory-ish limit</span><span class="tm-resource-number">' +
                    '<input type="number" min="0" max="8192" step="32" value="' + escapeAttr(memoryBudget) + '" data-tm-resource-policy="memoryBudgetMb">' +
                    '<span>MB</span></span></label>' +
                '<label><span>At limit</span><select data-tm-resource-policy="action">' +
                    option('notify', action, 'Notify', escapeAttr, escapeHtml) +
                    option('throttle', action, 'Slow updates', escapeAttr, escapeHtml) +
                    option('suspend', action, 'Suspend', escapeAttr, escapeHtml) +
                    option('stop', action, 'Stop app', escapeAttr, escapeHtml) +
                '</select></label>' +
                '<label><span>Slowdown</span><select data-tm-resource-policy="throttleMultiplier">' +
                    option('2', String(multiplier), '2x', escapeAttr, escapeHtml) +
                    option('4', String(multiplier), '4x', escapeAttr, escapeHtml) +
                    option('8', String(multiplier), '8x', escapeAttr, escapeHtml) +
                    option('16', String(multiplier), '16x', escapeAttr, escapeHtml) +
                '</select></label>' +
            '</div>' +
            '<div class="tm-resource-actions">' +
                '<button class="am-toolbar-btn" type="button" data-tm-resource-mode="normal">' + renderIcon('status-success', 'tm-action-icon') + '<span>Resume</span></button>' +
                '<button class="am-toolbar-btn" type="button" data-tm-resource-mode="throttled">' + renderIcon('status-info', 'tm-action-icon') + '<span>Slow</span></button>' +
                '<button class="am-toolbar-btn" type="button" data-tm-resource-mode="suspended">' + renderIcon('status-warning', 'tm-action-icon') + '<span>Suspend</span></button>' +
                '<button class="am-toolbar-btn" type="button" data-tm-resource-reset>' + renderIcon('reload', 'tm-action-icon') + '<span>Reset policy</span></button>' +
                '<button class="am-toolbar-btn tm-resource-stop" type="button" data-tm-resource-stop>' + renderIcon('ui-close', 'tm-action-icon') + '<span>Stop</span></button>' +
            '</div>' +
            '</section>';
        return { html: html, selectedInstanceId: selected.id };
    }

    function bind(dock, context) {
        if (!dock || dock._vellumResourceControlsBound) return false;
        dock._vellumResourceControlsBound = true;
        context = context || {};
        dock.addEventListener('click', function (event) {
            var control = event.target && event.target.closest
                ? event.target.closest('[data-tm-resource-instance]') : null;
            var manager = context.getManager && context.getManager();
            if (!control || !manager) return;
            var instanceId = control.getAttribute('data-tm-resource-instance') || '';
            var modeButton = event.target.closest('[data-tm-resource-mode]');
            if (modeButton) {
                manager.setInstanceMode(instanceId, modeButton.getAttribute('data-tm-resource-mode'), {
                    source: 'manual',
                    reason: 'Changed in Task Manager.'
                });
                context.render();
                return;
            }
            if (event.target.closest('[data-tm-resource-reset]')) {
                manager.resetPolicy(control.getAttribute('data-tm-resource-app') || '');
                context.render();
                return;
            }
            if (event.target.closest('[data-tm-resource-stop]')) {
                Promise.resolve(manager.stopInstance(instanceId, {
                    source: 'manual',
                    reason: 'Stopped in Task Manager.'
                })).then(context.render, context.render);
            }
        });
        dock.addEventListener('change', function (event) {
            var input = event.target && event.target.closest
                ? event.target.closest('[data-tm-resource-policy]') : null;
            var control = input && input.closest('[data-tm-resource-app]');
            var manager = context.getManager && context.getManager();
            if (!input || !control || !manager) return;
            var key = input.getAttribute('data-tm-resource-policy') || '';
            var value = input.value;
            if (key === 'cpuBudgetPercent' || key === 'memoryBudgetMb' || key === 'throttleMultiplier') {
                value = Number(value);
            }
            var patch = {};
            patch[key] = value;
            manager.setPolicy(control.getAttribute('data-tm-resource-app') || '', patch);
            context.render();
        });
        return true;
    }

    modules.taskManagerResourceControls = Object.freeze({
        priorityLabel: priorityLabel,
        actionLabel: actionLabel,
        render: render,
        bind: bind
    });
})(window);
