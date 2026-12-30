// ===== PRINT HELPER FUNCTIONS MODULE =====
// Extracted from app.js for better code organization

(function() {
    'use strict';

// Console helper functions for adjusting print variables

function setPrintVars(vars) {
    const defaults = {
        pageScale: 0.88,
        pageMarginLeft: '0px',
        pageMarginTop: '0px',
        bgScale: null,
        bgScaleX: 1.68,
        bgScaleY: 1.68,
        bgX: '20px',
        bgY: '0px',
        overlayScale: null,
        overlayScaleX: 1.598,
        overlayScaleY: 1.598,
        overlayX: '20px',
        overlayY: '0px'
    };

    const v = { ...defaults, ...vars };

    if (v.bgScale !== null) {
        v.bgScaleX = v.bgScale;
        v.bgScaleY = v.bgScale;
    }

    if (v.overlayScale !== null) {
        v.overlayScaleX = v.overlayScale;
        v.overlayScaleY = v.overlayScale;
    }

    document.documentElement.style.setProperty('--print-page-scale', v.pageScale.toString());
    document.documentElement.style.setProperty('--print-page-margin-top', v.pageMarginTop);
    document.documentElement.style.setProperty('--print-page-margin-left', v.pageMarginLeft);
    document.documentElement.style.setProperty('--print-bg-scale-x', v.bgScaleX.toString());
    document.documentElement.style.setProperty('--print-bg-scale-y', v.bgScaleY.toString());
    document.documentElement.style.setProperty('--print-bg-offset-top', v.bgY);
    document.documentElement.style.setProperty('--print-bg-offset-left', v.bgX);
    document.documentElement.style.setProperty('--print-overlay-scale-x', v.overlayScaleX.toString());
    document.documentElement.style.setProperty('--print-overlay-scale-y', v.overlayScaleY.toString());
    document.documentElement.style.setProperty('--print-overlay-offset-top', v.overlayY);
    document.documentElement.style.setProperty('--print-overlay-offset-left', v.overlayX);
}

function setPrintVarsBack(vars) {
    const defaults = {
        pageScale: 0.88,
        pageMarginLeft: '0px',
        pageMarginTop: '0px',
        bgScale: null,
        bgScaleX: 1.68,
        bgScaleY: 1.68,
        bgX: '20px',
        bgY: '0px',
        overlayScale: null,
        overlayScaleX: 1.598,
        overlayScaleY: 1.598,
        overlayX: '20px',
        overlayY: '0px'
    };

    const v = { ...defaults, ...vars };

    if (v.bgScale !== null) {
        v.bgScaleX = v.bgScale;
        v.bgScaleY = v.bgScale;
    }

    if (v.overlayScale !== null) {
        v.overlayScaleX = v.overlayScale;
        v.overlayScaleY = v.overlayScale;
    }

    document.documentElement.style.setProperty('--print-back-page-scale', v.pageScale.toString());
    document.documentElement.style.setProperty('--print-back-page-margin-top', v.pageMarginTop);
    document.documentElement.style.setProperty('--print-back-page-margin-left', v.pageMarginLeft);
    document.documentElement.style.setProperty('--print-back-bg-scale-x', v.bgScaleX.toString());
    document.documentElement.style.setProperty('--print-back-bg-scale-y', v.bgScaleY.toString());
    document.documentElement.style.setProperty('--print-back-bg-offset-top', v.bgY);
    document.documentElement.style.setProperty('--print-back-bg-offset-left', v.bgX);
    document.documentElement.style.setProperty('--print-back-overlay-scale-x', v.overlayScaleX.toString());
    document.documentElement.style.setProperty('--print-back-overlay-scale-y', v.overlayScaleY.toString());
    document.documentElement.style.setProperty('--print-back-overlay-offset-top', v.overlayY);
    document.documentElement.style.setProperty('--print-back-overlay-offset-left', v.overlayX);
}

function setPrintVarsMonster(vars) {
    const defaults = {
        pageScale: 0.88,
        pageMarginLeft: '0px',
        pageMarginTop: '0px',
        bgScale: null,
        bgScaleX: 1.0,
        bgScaleY: 1.0,
        bgX: '0px',
        bgY: '0px',
        overlayScale: null,
        overlayScaleX: 1.0,
        overlayScaleY: 1.0,
        overlayX: '0px',
        overlayY: '0px'
    };

    const v = { ...defaults, ...vars };

    if (v.bgScale !== null) {
        v.bgScaleX = v.bgScale;
        v.bgScaleY = v.bgScale;
    }

    if (v.overlayScale !== null) {
        v.overlayScaleX = v.overlayScale;
        v.overlayScaleY = v.overlayScale;
    }

    document.documentElement.style.setProperty('--print-monster-page-scale', v.pageScale.toString());
    document.documentElement.style.setProperty('--print-monster-page-margin-top', v.pageMarginTop);
    document.documentElement.style.setProperty('--print-monster-page-margin-left', v.pageMarginLeft);
    document.documentElement.style.setProperty('--print-monster-bg-scale-x', v.bgScaleX.toString());
    document.documentElement.style.setProperty('--print-monster-bg-scale-y', v.bgScaleY.toString());
    document.documentElement.style.setProperty('--print-monster-bg-offset-top', v.bgY);
    document.documentElement.style.setProperty('--print-monster-bg-offset-left', v.bgX);
    document.documentElement.style.setProperty('--print-monster-overlay-scale-x', v.overlayScaleX.toString());
    document.documentElement.style.setProperty('--print-monster-overlay-scale-y', v.overlayScaleY.toString());
    document.documentElement.style.setProperty('--print-monster-overlay-offset-top', v.overlayY);
    document.documentElement.style.setProperty('--print-monster-overlay-offset-left', v.overlayX);
}

function getPrintVars() {
    const root = document.documentElement;
    const style = getComputedStyle(root);

    return {
        front: {
            pageScale: style.getPropertyValue('--print-page-scale'),
            pageMarginTop: style.getPropertyValue('--print-page-margin-top'),
            pageMarginLeft: style.getPropertyValue('--print-page-margin-left'),
            bgScaleX: style.getPropertyValue('--print-bg-scale-x'),
            bgScaleY: style.getPropertyValue('--print-bg-scale-y'),
            bgX: style.getPropertyValue('--print-bg-offset-left'),
            bgY: style.getPropertyValue('--print-bg-offset-top'),
            overlayScaleX: style.getPropertyValue('--print-overlay-scale-x'),
            overlayScaleY: style.getPropertyValue('--print-overlay-scale-y'),
            overlayX: style.getPropertyValue('--print-overlay-offset-left'),
            overlayY: style.getPropertyValue('--print-overlay-offset-top')
        },
        back: {
            pageScale: style.getPropertyValue('--print-back-page-scale'),
            pageMarginTop: style.getPropertyValue('--print-back-page-margin-top'),
            pageMarginLeft: style.getPropertyValue('--print-back-page-margin-left'),
            bgScaleX: style.getPropertyValue('--print-back-bg-scale-x'),
            bgScaleY: style.getPropertyValue('--print-back-bg-scale-y'),
            bgX: style.getPropertyValue('--print-back-bg-offset-left'),
            bgY: style.getPropertyValue('--print-back-bg-offset-top'),
            overlayScaleX: style.getPropertyValue('--print-back-overlay-scale-x'),
            overlayScaleY: style.getPropertyValue('--print-back-overlay-scale-y'),
            overlayX: style.getPropertyValue('--print-back-overlay-offset-left'),
            overlayY: style.getPropertyValue('--print-back-overlay-offset-top')
        },
        monster: {
            pageScale: style.getPropertyValue('--print-monster-page-scale'),
            pageMarginTop: style.getPropertyValue('--print-monster-page-margin-top'),
            pageMarginLeft: style.getPropertyValue('--print-monster-page-margin-left'),
            bgScaleX: style.getPropertyValue('--print-monster-bg-scale-x'),
            bgScaleY: style.getPropertyValue('--print-monster-bg-scale-y'),
            bgX: style.getPropertyValue('--print-monster-bg-offset-left'),
            bgY: style.getPropertyValue('--print-monster-bg-offset-top'),
            overlayScaleX: style.getPropertyValue('--print-monster-overlay-scale-x'),
            overlayScaleY: style.getPropertyValue('--print-monster-overlay-scale-y'),
            overlayX: style.getPropertyValue('--print-monster-overlay-offset-left'),
            overlayY: style.getPropertyValue('--print-monster-overlay-offset-top')
        }
    };
}

    // Expose functions to window
    window.setPrintVars = setPrintVars;
    window.setPrintVarsBack = setPrintVarsBack;
    window.setPrintVarsMonster = setPrintVarsMonster;
    window.getPrintVars = getPrintVars;

})();
