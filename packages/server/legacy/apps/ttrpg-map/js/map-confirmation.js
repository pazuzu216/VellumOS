(function (root) {
    'use strict';
    function copy(value) { return JSON.parse(JSON.stringify(value)); }
    function validCommit(value, gameId, projectId) {
        return !!(value && typeof value.commitId === 'string' && value.commitId &&
            value.gameId === gameId && value.projectId === projectId &&
            Number.isInteger(value.committedRevision) && value.committedRevision >= 0);
    }
    function create() {
        var durable = null;
        return {
            reset: function () { durable = null; },
            saved: function (snapshot) {
                var project = snapshot && (snapshot.project || snapshot);
                var commit = project && project.confirmationCommit;
                if (!project || !validCommit(commit, snapshot.gameId || commit && commit.gameId, project.id)) return false;
                if (durable && commit.committedRevision < durable.commit.committedRevision) return false;
                var objects = (project.scenes || []).flatMap(function (scene) { return (scene.objects || []).map(function (object) {
                    return { sceneId: scene.id, id: object.id, ownerLogin: object.ownerLogin, objectVersion: object.objectVersion || 0 };
                }); });
                durable = copy({ commit: commit, transfers: project.tokenTransfers || [], receipts: project.objectReceipts || [], objects: objects });
                return true;
            },
            commit: function () { return durable ? copy(durable.commit) : null; },
            removed: function (project) {
                var ids = new Set((project.scenes || []).flatMap(function (scene) { return (scene.objects || []).map(function (object) {
                    return scene.id + '\u0000' + object.id;
                }); }));
                return durable ? copy(durable.objects.filter(function (object) {
                    return !ids.has(object.sceneId + '\u0000' + object.id);
                })) : [];
            },
            transfer: function (operationId, actorLogin) {
                var record = durable && durable.transfers.find(function (entry) {
                    return entry.operationId === operationId && String(entry.actorLogin).toLowerCase() === String(actorLogin).toLowerCase();
                });
                return record ? Object.assign(copy(record), copy(durable.commit), { confirmed: true }) : null;
            },
            receipts: function () {
                return durable ? durable.receipts.map(function (entry) {
                    return Object.assign(copy(entry), copy(durable.commit), { confirmed: true });
                }) : [];
            }
        };
    }
    function match(entry, receipt, context) {
        var ctx = context || {};
        if (!entry || !receipt || !receipt.confirmed || !validCommit(receipt, ctx.gameId, ctx.projectId) ||
            entry.gameId && entry.gameId !== ctx.gameId || entry.projectId && entry.projectId !== ctx.projectId ||
            receipt.sceneId !== entry.sceneId || receipt.objectId !== entry.objectId) return false;
        if (receipt.status === 'overridden') {
            return Array.isArray(receipt.fields) &&
                receipt.fields.some(function (field) { return Number((receipt.fieldVersions || {})[field]) >
                    Number(entry.baseFieldVersions && entry.baseFieldVersions[field] != null ? entry.baseFieldVersions[field] : entry.baseObjectVersion || 0); });
        }
        return receipt.clientId === entry.clientId && Number(receipt.sequence) >= Number(entry.sequence) &&
            (!entry.actorLogin || String(entry.actorLogin).toLowerCase() === String(receipt.actorLogin).toLowerCase()) &&
            ['applied', 'deleted', 'created', 'conflict', 'cancelled'].indexOf(receipt.status) >= 0;
    }
    root.MapConfirmation = { create: create, match: match, validCommit: validCommit, version: 1 };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.MapConfirmation;
})(typeof window !== 'undefined' ? window : globalThis);
