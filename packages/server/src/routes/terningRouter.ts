// @ts-nocheck
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTerningRouter = createTerningRouter;
const express_1 = require("express");
import { compileArithmetic, RollExpressionError } from "../services/rollArithmetic";
import { lookupGeneralShake } from "../services/generalShakePreparation";
import { checkRollCount, RollLimitError, withRollBudget } from "../../../shared/src/rng/roll-budget";
const bcrypt = require("bcrypt");
const fs = require("fs");
const path = require("path");
const { once } = require("events");
const { isInternalHttp } = require("../services/browserRequestPolicy");
const { configuredByteLimit, ContentReadError, consumeLocalFile, MiB, previewLocalFile } = require("../services/boundedContentRead");
const childProcess = require("child_process");
const broadcastConfigStore_1 = require("../services/broadcastConfigStore");
const yearZeroBridge_1 = require("../services/yearZeroBridge");
const webdavService_1 = require("../services/webdavService");
const rollLogService_1 = require("../services/rollLogService");
const safeDirectoryList_1 = require("../services/safeDirectoryList");
const publicFileOperationQueue_1 = require("../services/publicFileOperationQueue");
const atomicFileWrite_1 = require("../services/atomicFileWrite");
const gameBackupService_1 = require("../services/gameBackupService");
const productionDiagnosticTimeline_1 = require("../services/productionDiagnosticTimeline");
const permSvc = require("../services/permissionService");
async function withFileReadSignal(res, work) {
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    const deadline = setTimeout(close, 60_000);
    try {
        return await work(controller.signal);
    } finally {
        clearTimeout(deadline);
        res.off("close", close);
    }
}

function sendFileReadFailure(res, error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    res.removeHeader("Content-Disposition");
    res.removeHeader("X-Download-Filename");
    res.removeHeader("Accept-Ranges");
    if (error instanceof ContentReadError) {
        res.setHeader("X-TSim-Error-Code", error.code);
        return res.status(error.status).type("text/plain").send(error.message);
    }
    if (error.name === "AbortError") return res.status(504).type("text/plain").send("File read timed out");
    if (error.code === "ERR_PADDING_2" || String(error.code || "").startsWith("ERR_CL_") || error.code === "Z_BUF_ERROR") {
        return res.status(422).type("text/plain").send("Invalid Brotli file");
    }
    return res.status(500).type("text/plain").send("Error reading file");
}
const ROLL_VERBOSE_LOGS = process.env.TSIM_ROLL_VERBOSE_LOGS === "1";
const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_POLL_SECONDS = 15;
const LONG_POLL_TICK_MS = 500;
const TOKEN_REGEX = /^__(pc|html|css|js|all)([\s\S]*)__(pc|html|css|js|all)$/i;
const SYSTEM_CODE_LOOKUP = {
    generelt: 0,
    d6: 1,
    gurps: 2,
    mutant: 3,
    tl: 4,
    b5: 5,
    wod: 6,
    wodv2: 7,
    loop: 8,
    m0: 9,
    labyrinth: 10,
    ss: 11,
    sw: 12,
    gurpssg: 13,
    savage: 14,
    trinity: 15,
    earthdawn: 16,
    runequest: 17,
    rifts: 18,
};
// Rate limiting for login attempts
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const refreshName = req => req.adminListener ? "tsim.admin.rid" : "tsim.rid";
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
interface LoginAttemptRecord {
    attempts: number;
    firstAttempt: number;
    lockedUntil: number | null;
}
const loginAttempts = new Map<string, LoginAttemptRecord>();
const FLS_STAT_CONCURRENCY = 16;
const FLS_NEGATIVE_CACHE_TTL_MS = 3000;
const FLS_NEGATIVE_CACHE_MAX = 200;
const flsInFlight = new Map<string, Promise<any[]>>();
const flsNegativeCache = new Map<string, { expiresAt: number; status: number; body: string }>();
const cleanupDeletePendingLastRun = new Map<string, number>();
const cleanupDeletePendingRunning = new Set<string>();
const permissionCleanupPending = new Map<string, Set<string>>();
const permissionCleanupTimers = new Map<string, NodeJS.Timeout>();

const PUBLIC_FILE_QUEUE_KOMS = new Set([
    "FCP",
    "FDOWNLOAD",
    "FMKDIR",
    "FMV",
    "FRM",
    "FRMDIR",
]);
const USER_OPERATION_DIAGNOSTIC_KOMS = new Set([
    "LOGIN",
    "REFRESHSESSION",
    "RND",
    "GAMECREATE",
    "GAMEENTER",
    "GAMEEXIT",
    "GAMEINVITE",
    "GAMEACCEPT",
    "GAMEBROADCAST",
    "GAMEINFO",
]);
const VTT_ONLY_KOMS = new Set([
    "RND",
    "C",
    "FP",
    "ENTROPY",
    "GAMECREATE",
    "GAMEDELETE",
    "GAMEINVITE",
    "GAMEUNINVITE",
    "GAMEACCEPT",
    "GAMEDECLINE",
    "GAMEENTER",
    "GAMEEXIT",
    "GAMELIST",
    "GAMEINFO",
    "GAMEBROADCAST",
    "GAMESETSHEET",
    "GROUPADD",
    "GROUPDEL",
    "GROUPMOD",
    "GROUPS",
]);
const DEFAULT_USER_OPERATION_SLOW_MS = 750;
const RECENT_USER_OPERATION_WINDOW_MS = 60_000;
let lastUserOperationAt = 0;

function getRecentUserOperationAgeMs(now = Date.now()): number {
    if (!lastUserOperationAt) return Number.POSITIVE_INFINITY;
    return Math.max(0, Math.floor(now - lastUserOperationAt));
}

function readUserOperationSlowMs(): number {
    const rawValue = String(process.env.TSIM_USER_OPERATION_SLOW_MS || "").trim();
    if (!rawValue) return DEFAULT_USER_OPERATION_SLOW_MS;
    const configured = Number(rawValue);
    if (!Number.isFinite(configured) || configured < 0) {
        return DEFAULT_USER_OPERATION_SLOW_MS;
    }
    return Math.min(60_000, Math.floor(configured));
}

function attachUserOperationDiagnostics(req, res, kom: string): void {
    if (!USER_OPERATION_DIAGNOSTIC_KOMS.has(kom)) return;
    const startedAt = Date.now();
    lastUserOperationAt = startedAt;
    let recorded = false;
    const complete = (outcome: "response" | "aborted") => {
        if (recorded) return;
        recorded = true;
        const durationMs = Math.max(0, Date.now() - startedAt);
        const statusCode = Number(res.statusCode || 0);
        const thresholdMs = readUserOperationSlowMs();
        const failed = statusCode >= 500;
        if (outcome !== "aborted" && !failed && durationMs < thresholdMs) return;

        const category = kom === "RND" ? "roll" : "system";
        const result = outcome === "aborted" ? "aborted" : failed ? "failed" : "slow";
        const username = String(req.session?.username || req.query?.navn || "").trim();
        const requestId = String(req.get?.("x-request-id") || "").trim();
        (0, productionDiagnosticTimeline_1.recordProductionDiagnostic)(
            `${category}:http-user-operation-${result}`,
            {
                command: kom,
                method: String(req.method || "GET").toUpperCase(),
                durationMs,
                thresholdMs,
                statusCode,
                outcome,
                username,
                gameName: String(req.query?.name || "").trim(),
                browsertag: String(req.query?.browsertag || "").trim(),
                port: String(req.socket?.localPort || ""),
                requestId,
            },
            {
                category,
                severity: outcome === "aborted" || failed ? "error" : "warn",
                correlationId: requestId ? `http:${requestId}` : undefined,
            },
        );
    };
    res.once("finish", () => complete("response"));
    res.once("close", () => {
        if (!res.writableEnded) complete("aborted");
    });
}

function isQueuedPublicFileKom(kom: string): boolean {
    return PUBLIC_FILE_QUEUE_KOMS.has(String(kom || "").trim().toUpperCase());
}

function getFlsCacheKey(username: string, absolutePath: string, showAll: boolean): string {
    return `${String(username || "").toLowerCase()}|${absolutePath}|${showAll ? 1 : 0}`;
}

function getFlsErrorResponse(error: any): { status: number; body: string } {
    const code = safeDirectoryList_1.getDirectoryListErrorCode(error);
    if (code === "FILE_LIST_TIMEOUT") return { status: 504, body: "FILE_LIST_TIMEOUT" };
    if (code === "DIR_NOT_FOUND") return { status: 404, body: "DIR_NOT_FOUND" };
    if (code === "NOT_A_DIRECTORY") return { status: 400, body: "NOT_A_DIRECTORY" };
    if (code === "PERMISSION_DENIED") return { status: 403, body: "PERMISSION_DENIED" };
    if (code === "SERVER_BUSY_FILE_QUEUE") return { status: 503, body: "SERVER_BUSY_FILE_QUEUE" };
    return { status: 500, body: "Error listing directory" };
}

function cacheFlsNegativeResult(cacheKey: string, response: { status: number; body: string }) {
    if (response.body !== "DIR_NOT_FOUND" && response.body !== "NOT_A_DIRECTORY") return;
    if (flsNegativeCache.size >= FLS_NEGATIVE_CACHE_MAX) {
        const firstKey = flsNegativeCache.keys().next().value;
        if (firstKey) flsNegativeCache.delete(firstKey);
    }
    flsNegativeCache.set(cacheKey, {
        expiresAt: Date.now() + FLS_NEGATIVE_CACHE_TTL_MS,
        status: response.status,
        body: response.body,
    });
}

function getCachedFlsNegativeResult(cacheKey: string): { status: number; body: string } | null {
    const cached = flsNegativeCache.get(cacheKey);
    if (!cached) return null;
    if (cached.expiresAt <= Date.now()) {
        flsNegativeCache.delete(cacheKey);
        return null;
    }
    return { status: cached.status, body: cached.body };
}

const INLINE_DOWNLOAD_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".m4b": "audio/mp4",
    ".aac": "audio/aac",
    ".mka": "audio/x-matroska",
    ".weba": "audio/webm",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".wma": "audio/x-ms-wma",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
});

function inferInlineDownloadContentType(fileName: string): string {
    const ext = path.extname(String(fileName || "")).toLowerCase();
    return INLINE_DOWNLOAD_CONTENT_TYPES[ext] || "application/octet-stream";
}

type SingleHttpByteRange = { start: number; end: number };

function parseSingleHttpByteRange(value: string, fileSize: number): SingleHttpByteRange | "invalid" | null {
    const rangeHeader = String(value || "").trim();
    if (!rangeHeader) return null;

    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
    if (!match || (!match[1] && !match[2]) || fileSize <= 0) return "invalid";

    if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "invalid";
        return {
            start: Math.max(0, fileSize - suffixLength),
            end: fileSize - 1,
        };
    }

    const start = Number(match[1]);
    const requestedEnd = match[2] ? Number(match[2]) : fileSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) ||
        start < 0 || requestedEnd < start || start >= fileSize) {
        return "invalid";
    }
    return { start, end: Math.min(requestedEnd, fileSize - 1) };
}

function getLoginAttemptKey(ip: string, username: string): string {
    // Track by IP + username combination to prevent both IP-based and user-targeted attacks
    return `${ip}:${username.toLowerCase()}`;
}

function isLoginLocked(ip: string, username: string): { locked: boolean; remainingSeconds: number } {
    const key = getLoginAttemptKey(ip, username);
    const record = loginAttempts.get(key);
    if (!record || !record.lockedUntil) {
        return { locked: false, remainingSeconds: 0 };
    }
    const now = Date.now();
    if (now >= record.lockedUntil) {
        // Lockout expired, reset
        loginAttempts.delete(key);
        return { locked: false, remainingSeconds: 0 };
    }
    return { locked: true, remainingSeconds: Math.ceil((record.lockedUntil - now) / 1000) };
}

function recordFailedLogin(ip: string, username: string): { locked: boolean; attemptsRemaining: number } {
    const key = getLoginAttemptKey(ip, username);
    const now = Date.now();
    let record = loginAttempts.get(key);

    if (!record) {
        record = { attempts: 0, firstAttempt: now, lockedUntil: null };
    }

    // Reset if first attempt was more than lockout period ago (sliding window)
    if (now - record.firstAttempt > LOGIN_LOCKOUT_MS) {
        record = { attempts: 0, firstAttempt: now, lockedUntil: null };
    }

    record.attempts += 1;

    if (record.attempts >= LOGIN_MAX_ATTEMPTS) {
        record.lockedUntil = now + LOGIN_LOCKOUT_MS;
        loginAttempts.set(key, record);
        return { locked: true, attemptsRemaining: 0 };
    }

    loginAttempts.set(key, record);
    return { locked: false, attemptsRemaining: LOGIN_MAX_ATTEMPTS - record.attempts };
}

function clearLoginAttempts(ip: string, username: string): void {
    const key = getLoginAttemptKey(ip, username);
    loginAttempts.delete(key);
}

// General rate limiting to prevent DOS attacks (token bucket algorithm)
const RATE_LIMIT_REQUESTS_PER_SECOND = 30; // Sustained rate limit
const RATE_LIMIT_BURST = 120; // Allow bursts (lobby loads ~40-60 requests at once)
const RATE_LIMIT_WINDOW_MS = 1000; // 1 second window

interface RateLimitRecord {
    tokens: number;
    lastRefill: number;
}
const rateLimitStore = new Map<string, RateLimitRecord>();

// Cleanup old rate limit records periodically (every 5 minutes)
const rateLimitCleanupTimer = setInterval(() => {
    const now = Date.now();
    const staleThreshold = 5 * 60 * 1000; // Remove records not seen in 5 minutes
    for (const [ip, record] of rateLimitStore.entries()) {
        if (now - record.lastRefill > staleThreshold) {
            rateLimitStore.delete(ip);
        }
    }
}, 5 * 60 * 1000);
if (typeof rateLimitCleanupTimer.unref === "function") {
    rateLimitCleanupTimer.unref();
}

function checkRateLimit(ip: string): { allowed: boolean; retryAfterMs: number } {
    const now = Date.now();
    let record = rateLimitStore.get(ip);

    if (!record) {
        // New IP - start with full bucket
        record = { tokens: RATE_LIMIT_BURST - 1, lastRefill: now };
        rateLimitStore.set(ip, record);
        return { allowed: true, retryAfterMs: 0 };
    }

    // Refill tokens based on time elapsed
    const elapsed = now - record.lastRefill;
    const tokensToAdd = (elapsed / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_REQUESTS_PER_SECOND;
    record.tokens = Math.min(RATE_LIMIT_BURST, record.tokens + tokensToAdd);
    record.lastRefill = now;

    if (record.tokens >= 1) {
        // Consume a token
        record.tokens -= 1;
        rateLimitStore.set(ip, record);
        return { allowed: true, retryAfterMs: 0 };
    }

    // No tokens available - calculate wait time
    const tokensNeeded = 1 - record.tokens;
    const waitMs = (tokensNeeded / RATE_LIMIT_REQUESTS_PER_SECOND) * RATE_LIMIT_WINDOW_MS;
    rateLimitStore.set(ip, record);
    return { allowed: false, retryAfterMs: Math.ceil(waitMs) };
}

const CREEPY_MESSAGES = [
    "I am the bad guy because that is a role that must be filled\\c whats your excuse?",
    "Sometimes we must face the demons within ourselves\\c to find the angels of our better nature.",
    "Friends are like glitter filled balloons\\c if you pump them full of air\\c then stab them they explode everywhere... The question is witch is harder to clean up?",
    "There are those who are afraid of the dark\\c not just because its dark\\c but because of whats inside the darkness.",
    "I have been bent\\c burned\\c and thrown to the ground but now Im in a better shape.",
    "I am ready to meet my maker. Whether my maker is prepared to meet me is another matter.",
    "Nothing fixes a thing so intently in the memory as the wish to forget it.",
    "Life is but a nightmare\\c death will wake you.",
    "There is nothing quite so good as burial at sea. It is simple\\c tidy\\c and not very incriminating.",
    "The world is indeed comic\\c but the joke is on mankind.",
    "It was night\\c and the rain fell; and falling\\c it was rain\\c but\\c having fallen\\c it was blood.",
    "Deep into that darkness peering\\c long I stood there\\c wondering\\c fearing\\c doubting\\c dreaming dreams no mortal ever dared to dream before.",
];
function hasLabelPrefix(candidate, labelInfo) {
    const trimmed = candidate.trimStart();
    if (!trimmed) {
        return false;
    }
    if (labelInfo.kind === "colon") {
        if (!trimmed.toLowerCase().startsWith(labelInfo.value.toLowerCase())) {
            return false;
        }
        const remainder = trimmed.slice(labelInfo.value.length);
        return remainder.trimStart().startsWith(":");
    }
    return trimmed.startsWith(labelInfo.value);
}
function applyLabelToExpression(expression, labelInfo) {
    if (!labelInfo) {
        return expression;
    }
    const trimmedExpr = expression.trim();
    if (!trimmedExpr) {
        return labelInfo.kind === "colon" ? `${labelInfo.value}:` : `${labelInfo.value}()`;
    }
    if (labelInfo.kind === "colon") {
        return `${labelInfo.value}:${trimmedExpr}`;
    }
    const exprWithParens = trimmedExpr.startsWith("(") ? trimmedExpr : `(${trimmedExpr})`;
    return `${labelInfo.value}${exprWithParens}`;
}
function resolveDisplayExpression(expression, displayExpression, labelInfo) {
    const provided = displayExpression && displayExpression.trim().length > 0 ? displayExpression : undefined;
    if (!labelInfo) {
        return provided ?? expression;
    }
    if (provided) {
        if (hasLabelPrefix(provided, labelInfo)) {
            return provided;
        }
        return applyLabelToExpression(provided, labelInfo);
    }
    return applyLabelToExpression(expression, labelInfo);
}
function stripWrappingParentheses(value) {
    let result = value.trim();
    if (!result.startsWith("(") || !result.endsWith(")")) {
        return result;
    }
    const shouldStrip = (input) => {
        if (!input.startsWith("(") || !input.endsWith(")")) {
            return false;
        }
        let depth = 0;
        for (let i = 0; i < input.length; i += 1) {
            const char = input[i];
            if (char === "(") {
                depth += 1;
            }
            else if (char === ")") {
                depth -= 1;
                if (depth < 0) {
                    return false;
                }
                if (depth === 0 && i !== input.length - 1) {
                    return false;
                }
            }
        }
        return depth === 0;
    };
    while (shouldStrip(result)) {
        result = result.slice(1, -1).trim();
    }
    return result;
}
function stripQuotedTokenCalls(value) {
    if (!value.includes("\"")) {
        return value;
    }
    let result = "";
    let index = 0;
    const length = value.length;
    while (index < length) {
        const quoteStart = value.indexOf("\"", index);
        if (quoteStart === -1) {
            result += value.slice(index);
            break;
        }
        result += value.slice(index, quoteStart);
        const quoteEnd = value.indexOf("\"", quoteStart + 1);
        if (quoteEnd === -1) {
            result += value.slice(quoteStart);
            break;
        }
        let cursor = quoteEnd + 1;
        while (cursor < length && /\s/.test(value[cursor])) {
            cursor += 1;
        }
        if (cursor >= length || value[cursor] !== "(") {
            result += value.slice(quoteStart, cursor);
            index = cursor;
            continue;
        }
        let depth = 0;
        let end = cursor;
        while (end < length) {
            const char = value[end];
            if (char === "(") {
                depth += 1;
            }
            else if (char === ")") {
                depth -= 1;
                if (depth === 0) {
                    break;
                }
            }
            end += 1;
        }
        if (depth !== 0) {
            result += value.slice(quoteStart);
            break;
        }
        const inner = value.slice(cursor + 1, end);
        result += stripQuotedTokenCalls(inner);
        index = end + 1;
    }
    return result;
}
function extractExpressionParts(raw) {
    const trimmed = raw.trim();
    if (!trimmed) {
        return { expression: trimmed };
    }
    const quotedMatch = trimmed.match(/^((?:"[^"]+")|(?:'[^']+'))(.*)$/);
    if (quotedMatch) {
        const expr = quotedMatch[2]?.trim() ?? "";
        if (expr) {
            return { expression: expr, displayExpression: trimmed, label: { value: quotedMatch[1], kind: "quoted" } };
        }
    }
    const colonIndex = maskRollComments(trimmed).indexOf(":");
    if (colonIndex > 0) {
        const expr = trimmed.slice(colonIndex + 1).trim();
        if (expr) {
            const labelValue = trimmed.slice(0, colonIndex).trim();
            return { expression: expr, displayExpression: trimmed, label: { value: labelValue, kind: "colon" } };
        }
    }
    return { expression: trimmed };
}

const GENERAL_DICE_DOT_SUFFIX_ERROR = 'Syntax error: Put roll comments in double quotes.';
const GENERAL_DICE_DECIMAL_SUFFIX_ERROR = 'Syntax error: Use an operator before a decimal modifier, for example 1d100+0.1.';
const GENERAL_DICE_COMMA_ERROR = 'Syntax error: Commas cannot separate roll terms. Use 1t10+50 to add 50 or 1t10+0.50 to add a fraction.';

function maskRollComments(expression: string): string {
    return expression.replace(/"[^"]*"|'[^']*'/g, match => " ".repeat(match.length));
}

function compileGeneralArithmetic(input: string) {
    const colon = maskRollComments(input).indexOf(":");
    const expr = colon > 0 ? input.slice(colon + 1) : input;
    // Preserve the legacy breakdown, but never join two numbers across a comment.
    const arithmetic = expr.replace(/"[^"]*"|'[^']*'/g, (comment, offset) =>
        /[\w.]/.test(expr[offset - 1] || " ") && /[\w.]/.test(expr[offset + comment.length] || " ") ? " " : "");
    return compileArithmetic(arithmetic, true);
}

function findGeneralRollSyntaxError(expression: string): string | undefined {
    const { expression: diceExpression } = extractExpressionParts(maskRollComments(expression));
    // General's arithmetic functions are unary: a comma is not a roll operator.
    if (diceExpression.includes(",")) return GENERAL_DICE_COMMA_ERROR;
    const suffix = /(?<![\p{L}\p{N}_])\d*\s*[dt]\s*\d*\.([\p{L}\p{Nd}])/iu.exec(diceExpression)?.[1];
    if (!suffix) return undefined;
    return /\p{Nd}/u.test(suffix) ? GENERAL_DICE_DECIMAL_SUFFIX_ERROR : GENERAL_DICE_DOT_SUFFIX_ERROR;
}

export function getGeneralRollSyntaxError(system: string, expression: string): string | undefined {
    return mapSystemCode(system) === SYSTEM_CODE_LOOKUP.generelt ? findGeneralRollSyntaxError(expression) : undefined;
}

export function usesGeneralArithmetic(system: string): boolean {
    return mapSystemCode(system) === SYSTEM_CODE_LOOKUP.generelt;
}

const FORTUNE_RULES = {
    "1": { min: 2, delta: -2, next: (current) => current - 2 },
    "2": { min: 2, delta: -2, next: (current) => current - 2 },
    "3": { min: 1, delta: -1, next: (current) => current - 1 },
    "4": { min: 2, delta: -2, next: () => 0 },
    "5": { min: 1, delta: -1, next: (current) => current - 1 },
};
function parseDice(input) {
    const sanitized = input.replace(/\s+/g, "");
    if (!sanitized) {
        return { count: 1, sides: 6 };
    }
    // Strict match: Optional count + (d/t + sides)
    // e.g. "1t6", "d6", "10t100", "-1t6"
    // Note: Bare numbers like "5" should NOT be treated as dice - they're math expressions
    const match = sanitized.match(/^([+-]?\d+)?([dt](\d+)?)?$/i);
    if (match) {
        // match[1] = count (with optional sign)
        // match[2] = d/t part
        // match[3] = sides

        // If we matched nothing meaningful, or just a number without d/t indicator
        // (bare numbers should be math expressions, not dice)
        if (!match[2]) {
            return { count: 0, sides: 0 };
        }

        const count = match[1] ? Number(match[1]) : 1;
        const sides = match[3] ? Number(match[3]) : 6;

        if (Number.isFinite(count) && Number.isFinite(sides)) {
            return { count, sides };
        }
    }
    return { count: 0, sides: 0 };
}
function parseDiceSet(input) {
    if (!input)
        return undefined;
    const sanitized = input.replace(/\s+/g, "");
    if (!/[+-]/.test(sanitized))
        return undefined;
    const terms = [];
    let index = 0;
    while (index < sanitized.length) {
        let sign = 1;
        const char = sanitized[index];
        if (char === "+" || char === "-") {
            sign = char === "-" ? -1 : 1;
            index += 1;
        }
        else if (terms.length > 0) {
            // missing operator between terms
            return undefined;
        }
        const match = sanitized.slice(index).match(/^(?<![a-zA-Z])(\d+)[dtd]?(\d*)/i);
        if (!match)
            return undefined;
        const count = Number(match[1]);
        const sides = match[2] && match[2].length > 0 ? Number(match[2]) : 6;
        if (!Number.isFinite(count) || !Number.isFinite(sides)) {
            return undefined;
        }
        // Allow 0 count or 0 sides - will be handled later as returning 0
        terms.push({ count: Math.floor(Math.max(0, count)), sides: Math.floor(Math.max(0, sides)), sign });
        index += match[0].length;
    }
    if (terms.length < 2)
        return undefined;
    return terms;
}
function parseInteger(value, fallback) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
        return Math.floor(parsed);
    }
    return fallback;
}
function splitCardNumbers(input) {
    return input
        .split(/[,\s]+/)
        .map((token) => Number(token))
        .filter((value) => Number.isFinite(value))
        .map((value) => Math.floor(value));
}
const LEGACY_UNESCAPE = {
    "\\c": ",",
    "\\h": "#",
    "\\p": "+",
    "\\o": "&",
    "\\l": "<",
};
function mapSystemCode(systemParam) {
    const trimmed = systemParam.trim().toLowerCase();
    if (/^\d+$/.test(trimmed)) {
        const numeric = Number(trimmed);
        if (Number.isFinite(numeric)) {
            return numeric;
        }
    }
    return SYSTEM_CODE_LOOKUP[trimmed] ?? 0;
}
function detectClient(userAgent) {
    if (!userAgent)
        return {};
    // Check most specific browsers first, Chrome last (all Chromium browsers have Chrome/ in UA)
    const patterns = [
        { name: "Edge", regex: /Edg(?:e|A|iOS)?\/([\d.]+)/ },  // Edg/=desktop, Edge/=old, EdgA/=Android, EdgiOS/=iOS
        { name: "Opera", regex: /OPR\/([\d.]+)/ },
        { name: "Brave", regex: /Brave\/([\d.]+)/ },
        { name: "Vivaldi", regex: /Vivaldi\/([\d.]+)/ },
        { name: "Firefox", regex: /Firefox\/([\d.]+)/ },
        { name: "Safari", regex: /Version\/([\d.]+).*Safari\// },
        { name: "Chrome", regex: /Chrome\/([\d.]+)/ },  // Must be last among Chromium browsers
    ];
    for (const pattern of patterns) {
        const match = userAgent.match(pattern.regex);
        if (match) {
            return { browser: pattern.name, version: match[1] };
        }
    }
    if (/curl/i.test(userAgent)) {
        return { browser: "curl", version: "" };
    }
    if (/wget/i.test(userAgent)) {
        return { browser: "wget", version: "" };
    }
    return {};
}
function normalizeIp(ip) {
    if (!ip)
        return "-";
    const normalized = ip.toLowerCase();
    if (normalized === "127.0.0.1" || normalized === "::1" || normalized === "::ffff:127.0.0.1") {
        return "localhost";
    }
    return ip;
}
function escapeName(value) {
    return value.replace(/,/g, "\\c");
}
function escapeMessage(value) {
    return value
        .replace(/,/g, "\\c")
        .replace(/#/g, "\\h")
        .replace(/\+/g, "\\p")
        .replace(/&/g, "\\o")
        .replace(/</g, "\\l");
}
function unescapeLegacyValue(value) {
    return value.replace(/\\[chpol]/g, (match) => LEGACY_UNESCAPE[match] ?? match);
}
function stripQuotes(value) {
    let result = value.trim();
    if ((result.startsWith("'") && result.endsWith("'")) ||
        (result.startsWith('"') && result.endsWith('"'))) {
        result = result.slice(1, -1);
    }
    return result;
}
function validatePasswordStrength(password: string): string | null {
    if (password.length < 8) {
        return "Passord må være minst 8 tegn";
    }
    if (!/[a-z]/.test(password)) {
        return "Passord må inneholde minst én liten bokstav";
    }
    if (!/[A-Z]/.test(password)) {
        return "Passord må inneholde minst én stor bokstav";
    }
    if (!/[0-9]/.test(password)) {
        return "Passord må inneholde minst ett tall";
    }
    return null; // Password is valid
}
function splitRecipientList(raw) {
    const tokens = [];
    let buffer = "";
    for (let i = 0; i < raw.length; i += 1) {
        const char = raw[i];
        if (char === ",") {
            if (buffer.trim()) {
                tokens.push(stripQuotes(unescapeLegacyValue(buffer)));
            }
            buffer = "";
            continue;
        }
        if (char === "\\" && i + 1 < raw.length) {
            buffer += `\\${raw[i + 1]}`;
            i += 1;
            continue;
        }
        buffer += char;
    }
    if (buffer.trim()) {
        tokens.push(stripQuotes(unescapeLegacyValue(buffer)));
    }
    return tokens.filter((token) => token.length > 0);
}
function parseBroadcastDirective(raw) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '""') {
        return { mode: "none", names: [] };
    }
    const normalized = stripQuotes(trimmed);
    const normalizedUpper = normalized.toUpperCase();
    if (normalizedUpper === "OFF") {
        return { mode: "none", names: [] };
    }
    if (normalized.toUpperCase() === "ALL") {
        return { mode: "all", names: [] };
    }
    if (normalizedUpper === "SL") {
        return { mode: "list", names: ["SL"] };
    }
    const names = splitRecipientList(trimmed);
    return { mode: "list", names };
}
function identityKey(value: string | undefined | null): string {
    return String(value || "").trim().toLowerCase();
}
function isReservedIdentityName(value: string | undefined | null): boolean {
    const key = identityKey(value);
    return key === "sl" || key === "gm";
}
function identityNameTakenByAnother(value: string | undefined | null, currentUsername?: string | null): boolean {
    const wanted = identityKey(value);
    const currentKey = identityKey(currentUsername);
    if (!wanted) return false;
    for (const user of users.values()) {
        const usernameKey = identityKey(user?.username);
        if (currentKey && usernameKey === currentKey) continue;
        if (usernameKey === wanted || identityKey(user?.displayName) === wanted) {
            return true;
        }
    }
    return false;
}
function addUniqueIdentity(values: string[], value: string | undefined | null): void {
    const text = String(value || "").trim();
    if (!text) return;
    if (!values.some((existing) => identityKey(existing) === identityKey(text))) {
        values.push(text);
    }
}
function getIdentityAliasesFor(sessionStore: any, value: string): string[] {
    const requested = String(value || "").trim();
    const aliases: string[] = [];
    addUniqueIdentity(aliases, requested);
    if (sessionStore && typeof sessionStore.getIdentityAliases === "function") {
        for (const alias of sessionStore.getIdentityAliases(requested)) {
            addUniqueIdentity(aliases, alias);
        }
    }
    if (sessionStore && typeof sessionStore.resolveSessionId === "function") {
        addUniqueIdentity(aliases, sessionStore.resolveSessionId(requested));
    }
    return aliases;
}
function resolveSessionIdentity(sessionStore: any, value: string): string {
    const requested = String(value || "").trim();
    return sessionStore && typeof sessionStore.resolveSessionId === "function"
        ? sessionStore.resolveSessionId(requested)
        : requested;
}
function hasSessionIdentity(sessionStore: any, value: string): boolean {
    if (!sessionStore) return false;
    if (typeof sessionStore.hasIdentity === "function") {
        return sessionStore.hasIdentity(value);
    }
    return typeof sessionStore.has === "function" ? sessionStore.has(value) : false;
}
function markDeliveredIdentity(delivered: Set<string>, sessionStore: any, value: string): void {
    for (const alias of getIdentityAliasesFor(sessionStore, value)) {
        const key = identityKey(alias);
        if (key) delivered.add(key);
    }
}
function wasDeliveredIdentity(delivered: Set<string>, sessionStore: any, value: string): boolean {
    return getIdentityAliasesFor(sessionStore, value).some((alias) => delivered.has(identityKey(alias)));
}
function logRollToFile(rollLogService, username, displayName, systemCode, expression, result, payload, messageId = "") {
    if (!rollLogService) return;
    try {
        rollLogService.logRoll({
            messageId: String(messageId || "").trim() || undefined,
            timestamp: Date.now(),
            username: username || "unknown",
            displayName: displayName || username || "unknown",
            system: String(systemCode || "0"),
            expression: expression || "",
            result: result || "",
            payload: payload || "",
        });
    } catch (err) {
        console.error(`[roll-log] Failed to log roll:`, err);
    }
}
function broadcastPayload(sessionStore, senderId, payload, skip = []) {
    // senderId must be the session key (naam) — same key used by syncGameBroadcastToSessionStore
    const senderSessionId = resolveSessionIdentity(sessionStore, senderId);
    const config = sessionStore.getBroadcastConfig(senderSessionId);
    if (!config)
        return;
    const senderLogin = resolveLoginForSessionId(sessionStore, senderSessionId);
    if (senderLogin && hasCanonicalGameBroadcast(senderLogin)) {
        return;
    }
    const delivered = new Set<string>();
    skip.forEach((name) => markDeliveredIdentity(delivered, sessionStore, name));
    markDeliveredIdentity(delivered, sessionStore, senderId);
    markDeliveredIdentity(delivered, sessionStore, senderSessionId);
    if (config.toAll) {
        for (const session of sessionStore.enumerate()) {
            if (!session.id)
                continue;
            if (wasDeliveredIdentity(delivered, sessionStore, session.id))
                continue;
            sessionStore.sendTo(session.id, payload);
            markDeliveredIdentity(delivered, sessionStore, session.id);
        }
    }
    if (config.targets.size > 0) {
        for (const target of config.targets) {
            const targetSessionId = resolveSessionIdentity(sessionStore, target);
            if (wasDeliveredIdentity(delivered, sessionStore, targetSessionId))
                continue;
            sessionStore.sendTo(targetSessionId, payload);
            markDeliveredIdentity(delivered, sessionStore, targetSessionId);
        }
    }
}
function resolveRecipients(raw, sender, store) {
    if (raw.toUpperCase() === "ALL") {
        const senderUpper = sender.toUpperCase();
        return store
            .enumerate()
            .map((session) => session.id)
            .filter((name) => Boolean(name))
            .filter((name) => name.toUpperCase() !== senderUpper)
            .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    }
    const unique = new Map();
    for (const token of splitRecipientList(raw)) {
        unique.set(token.toUpperCase(), token);
    }
    return Array.from(unique.values());
}
function formatRecipientSummary(recipients) {
    if (recipients.length === 0)
        return "";
    if (recipients.length === 1) {
        return recipients[0];
    }
    return recipients.map((name) => `'${name}'`).join("\\c");
}
function formatMissingList(names) {
    if (names.length === 0)
        return "";
    if (names.length === 1) {
        return names[0];
    }
    return names.map((name) => `"${name}"`).join("\\c");
}
function formatLegacyTimestamp(date) {
    const pad = (value, size = 2) => value.toString().padStart(size, "0");
    const day = pad(date.getDate());
    const month = pad(date.getMonth() + 1);
    const year = date.getFullYear();
    const hours = pad(date.getHours());
    const minutes = pad(date.getMinutes());
    const seconds = pad(date.getSeconds());
    const milliseconds = pad(date.getMilliseconds(), 3);
    return `${day}/${month}/${year} ${hours}:${minutes}:${seconds},${milliseconds}`;
}
function formatForSlClient(name, payload) {
    if (name.toUpperCase() !== "SL") {
        return payload;
    }
    if (!payload || payload === "OK") {
        return payload;
    }
    return payload;
}
function formatLegacyDiceResult(systemCode, diceExpr, values, player, timestamp, constantOffset = 0, note, displayExpression, labelInfo, options = {}) {
    const trimmedExpr = diceExpr.trim() || "1d6";
    const breakdownValues = values.length > 0 ? values : [0];
    const breakdownDefault = breakdownValues
        .map((value, index) => {
            if (index === 0)
                return value.toString();
            return value >= 0 ? `+${value}` : `${value}`;
        })
        .join("");
    const breakdownBase = options.breakdown ?? breakdownDefault;
    const needsParens = breakdownValues.length > 1;
    const baseWithParens = needsParens ? `(${breakdownBase})` : breakdownBase;
    const breakdownWithOffset = constantOffset === 0
        ? baseWithParens
        : `${baseWithParens}${constantOffset > 0 ? `+${constantOffset}` : constantOffset}`;
    const total = (options.total ?? breakdownValues.reduce((sum, value) => sum + value, 0)) + constantOffset;
    const statValues = values.length > 0 ? values.join(",") : "0";
    const countMatch = trimmedExpr.match(/^\s*(\d+)[dtd](\d*)/i);
    const parsedCount = countMatch ? Number(countMatch[1]) : breakdownValues.length;
    const parsedSides = countMatch
        ? (countMatch[2] && countMatch[2].length > 0 ? Number(countMatch[2]) : 6)
        : Math.max(...breakdownValues, 6);
    const statSummary = `${parsedSides}:${statValues}`;
    const setSummary = `${parsedCount}t${parsedSides}:${statValues}`;
    const sanitizedPlayer = player.replace(/#/g, "").replace(/\r?\n/g, "");
    const legacyStats = `${statSummary}|${setSummary}`;
    const noteSuffix = note ? ` ${note}` : "";
    const isYearZero = systemCode === 9 || systemCode === 10 || systemCode === 11;
    const isB5 = systemCode === SYSTEM_CODE_LOOKUP.b5;
    const displayExpr = resolveDisplayExpression(trimmedExpr, displayExpression, labelInfo);



    if (isB5 && values.length >= 2) {
        const d1 = values[0];
        const d2 = values[1];
        const val1 = -d1;
        const val2 = d2;
        const abs1 = Math.abs(val1);
        const abs2 = Math.abs(val2);
        let b5Result = 0;
        if (abs1 !== abs2) {
            b5Result = abs1 < abs2 ? val1 : val2;
        }
        const b5Total = b5Result + constantOffset;

        let specialMsg = "";
        if (d1 === 1 && d2 === 1) specialMsg = " Snake eyes!";
        if (d1 === 6 && d2 === 6) specialMsg = " Box cars!";

        const vanligTotal = d1 + d2 + constantOffset;
        const b5Breakdown = `(-${d1} +${d2})`;
        const b5BreakdownWithOffset = constantOffset !== 0 ? `${b5Breakdown}${constantOffset > 0 ? `+${constantOffset}` : constantOffset}` : b5Breakdown;

        const vanligBreakdown = `(${d1}+${d2})`;
        const vanligSuffix = constantOffset !== 0 ? `${constantOffset > 0 ? `+${constantOffset}` : constantOffset}` : "";

        return `${systemCode}#${timestamp} -  ${displayExpr}=${b5BreakdownWithOffset} = ${b5Total}${specialMsg} Vanlig: ${vanligBreakdown}${vanligSuffix} = ${vanligTotal}${noteSuffix} # ${legacyStats} # ${sanitizedPlayer}`;
    }

    if (isYearZero) {
        const rawExpr = diceExpr || trimmedExpr;
        const yzExpr = rawExpr;
        const labeled = resolveDisplayExpression(yzExpr, undefined, labelInfo);
        // Use the calculated breakdown and total instead of hardcoded values
        // Delphi omits " = total" when breakdown equals total (single value)
        const yzTotalSuffix = breakdownWithOffset === String(total) ? "" : ` = ${total}`;
        return `${systemCode}#${timestamp} -  ${labeled}=${breakdownWithOffset}${yzTotalSuffix}${noteSuffix} # ${legacyStats} # ${sanitizedPlayer}`;
    }
    // Delphi omits " = total" when breakdown equals total (single value like 0t0=0)
    const totalSuffix = breakdownWithOffset === String(total) ? "" : ` = ${total}`;
    return `${systemCode}#${timestamp} -  ${displayExpr}=${breakdownWithOffset}${totalSuffix}${noteSuffix} # ${legacyStats} # ${sanitizedPlayer}`;
}
function getDefaultDiceSides(systemCode) {
    if (systemCode === SYSTEM_CODE_LOOKUP.b5)
        return 6;
    if (systemCode === SYSTEM_CODE_LOOKUP.wod)
        return 10;
    if (systemCode === SYSTEM_CODE_LOOKUP.wodv2)
        return 10;
    if (systemCode === SYSTEM_CODE_LOOKUP.mutant)
        return 100;
    if (systemCode === SYSTEM_CODE_LOOKUP.tl)
        return 20;
    if (systemCode === SYSTEM_CODE_LOOKUP.gurps)
        return 6;
    if (systemCode === SYSTEM_CODE_LOOKUP.m0)
        return 6;
    if (systemCode === SYSTEM_CODE_LOOKUP.labyrinth)
        return 6;
    if (systemCode === SYSTEM_CODE_LOOKUP.ss)
        return 6;
    if (systemCode === SYSTEM_CODE_LOOKUP.d6)
        return 6;
    return 6;
}
function normalizeDefaultDiceExpression(expr, defaultSides) {
    const trimmed = expr.trim();
    if (!trimmed) {
        return `1t${defaultSides}`;
    }
    const missingSidesMatch = trimmed.match(/^(\d+)?\s*[dt]\s*$/i);
    if (missingSidesMatch) {
        const count = missingSidesMatch[1] && missingSidesMatch[1].length > 0 ? missingSidesMatch[1] : "1";
        return `${count}t${defaultSides}`;
    }
    return undefined;
}
function yearZeroGroups(canonical) {
    const groups = canonical.split("|").map(group => group.trim()).filter(Boolean);
    let count = 0;
    for (const group of groups) {
        const match = /^(\d+)[a-z]\d+$/i.exec(group);
        if (match) count += Number(match[1]);
    }
    checkRollCount(count);
    return groups;
}
function rollYearZero(params) {
    const stripCanonical = (value) => {
        if (!value)
            return value;
        const idx = value.lastIndexOf("_");
        if (idx >= 0 && idx < value.length - 1) {
            return value.slice(idx + 1).trim();
        }
        return value;
    };
    // Svärdets Sång & Mutant Year Zero: delegate fully to legacy pre/post to preserve push/ones logic and formatting
    if ((params.systemCode === SYSTEM_CODE_LOOKUP.ss || params.systemCode === SYSTEM_CODE_LOOKUP.m0) && params.bridge?.pre && params.bridge?.post) {
        let canonical = "";
        let originalExpr = "";
        if (params.diceExpr && params.diceExpr.includes("_")) {
            const separator = params.diceExpr.lastIndexOf("_");
            canonical = params.diceExpr.slice(0, separator);
            originalExpr = params.diceExpr.slice(separator + 1);
        }
        else {
            const pre = params.bridge.pre(params.systemCode, params.diceExpr);
            if (!pre || !pre.includes("_")) {
                return { ok: false, status: 400, error: "Unable to normalize SS expression" };
            }
            const separator = pre.lastIndexOf("_");
            canonical = pre.slice(0, separator);
            originalExpr = pre.slice(separator + 1);
        }
        const groups = yearZeroGroups(canonical);
        if (groups.length === 0) {
            return { ok: false, status: 400, error: "No dice to roll" };
        }
        const rndValues = [];
        const statSegments = [];
        const setSegments = [];
        for (const group of groups) {
            const match = group.match(/^(\d+)([a-z])(\d+)$/i);
            if (!match) {
                return { ok: false, status: 400, error: `Unsupported SS group '${group}'` };
            }
            const count = Number(match[1]);
            const sides = Number(match[3]);
            if (!Number.isFinite(count) || !Number.isFinite(sides) || count <= 0 || sides <= 0) {
                return { ok: false, status: 400, error: `Invalid dice specification '${group}'` };
            }
            const roll = params.rngService.rollDice(count, sides);
            rndValues.push(...roll.values);
            const joined = roll.values.length > 0 ? roll.values.join(",") : "0";
            statSegments.push(`${sides}:${joined}`);
            setSegments.push(`${count}${match[2].toLowerCase()}${sides}:${joined}`);
        }
        const statsString = `${statSegments.join(".")}|${setSegments.join(".")}`;
        const postResult = params.bridge.post(params.systemCode, originalExpr, rndValues);
        if (!postResult || postResult.length < 2) {
            return { ok: false, status: 500, error: "Failed to format SS result" };
        }
        const exprOut = postResult[0];
        const mathOut = postResult[1];
        const noteOut = postResult[2] ?? "";
        const totalPost = evaluateArithmeticExpression(mathOut) ?? Number(mathOut) ?? 0;
        // M0/SS/Labyrinth: Use Delphi format with "=4 = 5" placeholder
        // The client parses this, extracts dice values from stats, and recalculates the result
        const legacyLine = `${params.systemCode}#${params.timestamp} -  ${canonical}_${originalExpr}=4 = 5 #${statsString} # ${params.sanitizedPlayer}`;
        return { ok: true, legacyLine };
    }
    const rawExpr = params.displayExpression || params.diceExpr;
    const originalExpr = stripCanonical(rawExpr) || rawExpr;
    if (params.systemCode === SYSTEM_CODE_LOOKUP.m0) {
        let userExpr = stripCanonical(params.displayExpression || params.diceExpr) || "";
        // Fix for "press" command - extract just the dice expression after the :"
        // Format: "press N <dice> = <result> (<damage>):"<new_dice>
        const pressMatch = userExpr.match(/"press[^"]*:"(.+)$/i);
        if (pressMatch) {
            userExpr = pressMatch[1];
        } else {
            // Fallback: strip "press" and quotes, then take text before =
            userExpr = userExpr.replace(/^"?press\s*/gi, "").replace(/^"/g, "");
            const equalsIndex = userExpr.indexOf("=");
            if (equalsIndex !== -1) {
                userExpr = userExpr.slice(0, equalsIndex);
            }
        }
        // Strip any remaining quotes
        userExpr = userExpr.replace(/["':]/g, "").trim();

        const tokens = Array.from(userExpr.matchAll(/([+-])?\s*(\d+)?\s*(?<![a-zA-Z])([eyfgpbdt])(?!\s*6{2,})/gi));
        if (tokens.length > 0) {
            const counts = {};
            const letterOrder = [];
            for (const t of tokens) {
                const sign = t[1] === "-" ? -1 : 1;
                const count = t[2] ? Number(t[2]) : 1;
                const letter = (t[3] || "").toLowerCase();
                if (!Number.isFinite(count) || count <= 0)
                    continue;
                counts[letter] = (counts[letter] ?? 0) + sign * count;
                if (!letterOrder.includes(letter)) {
                    letterOrder.push(letter);
                }
            }
            const entries = letterOrder
                .map((letter) => {
                    const total = counts[letter] ?? 0;
                    if (!total)
                        return undefined;
                    return { letter, sign: total >= 0 ? 1 : -1, count: Math.abs(total) };
                })
                .filter((e) => e && e.count > 0);
            checkRollCount(entries.reduce((sum, entry) => sum + entry.count, 0));
            const constantExpr = userExpr.replace(/([+-])?\s*(\d+)?\s*(?<![a-zA-Z])[eyfgpbdt](?!\s*6{2,})/gi, (match) => {
                const signMatch = match.match(/^[+-]/);
                const sign = signMatch ? signMatch[0] : "+";
                return `${sign}0`;
            });
            const constantOffset = evaluateArithmeticExpression(constantExpr) ?? 0;
            if (entries.length > 0) {
                const statSegments = [];
                const setSegments = [];
                const breakdownParts = [];
                let successes = constantOffset;
                let onesEY = 0;
                let onesPB = 0;
                let letterEY;
                let letterPB;
                for (const entry of entries) {
                    const { sign, count, letter } = entry;
                    const roll = params.rngService.rollDice(count, 6);
                    const joined = roll.values.join(",");
                    statSegments.push(`6:${joined}`);
                    setSegments.push(`${sign < 0 ? "-" : ""}${count}${letter}6:${joined}`);
                    const segment = roll.values.length > 1 ? `(${roll.values.join("+")})` : `${roll.values[0] ?? 0}`;
                    breakdownParts.push({ segment, sign });
                    if (letter === "d" || letter === "t") {
                        const sum = roll.values.reduce((sum, v) => sum + v, 0);
                        successes += sign * sum;
                    }
                    else {
                        const ones = roll.values.filter((v) => v === 1).length;
                        if (ones > 0) {
                            if (letter === "e" || letter === "y") {
                                onesEY -= ones;
                                letterEY = letter;
                            }
                            if (letter === "p" || letter === "b") {
                                onesPB -= ones;
                                letterPB = letter;
                            }
                        }
                        const sixes = roll.values.filter((v) => v === 6).length;
                        successes += sign * sixes;
                    }
                }
                if (constantOffset !== 0) {
                    breakdownParts.push({ segment: `${Math.abs(constantOffset)}`, sign: constantOffset >= 0 ? 1 : -1 });
                }
                const statsString = `${statSegments.join(".")}|${setSegments.join(".")}`;
                // Build canonical as total dice count (all M0 colored dice are d6)
                const totalDiceCount = entries.reduce((sum, e) => sum + e.count, 0);
                const canonical = `${totalDiceCount}d6`;
                // M0: Use Delphi format with "=4 = 5" placeholder
                // The client parses this, extracts dice values from stats, and recalculates the result
                const legacyLine = `${params.systemCode}#${params.timestamp} -  ${canonical}_${userExpr}=4 = 5 #${statsString} # ${params.sanitizedPlayer}`;
                return { ok: true, legacyLine };
            }
        }
    }
    const normalized = normalizeYearZeroExpression(params.diceExpr.trim(), params.systemCode, params.bridge);
    if (!normalized.ok) {
        return normalized;
    }
    const { canonical, original } = normalized;
    const labyrinthLetters = [];
    const ssLetters = [];
    if (original) {
        if (params.systemCode === SYSTEM_CODE_LOOKUP.labyrinth) {
            const tokens = Array.from(original.matchAll(/([+-])?\s*(\d+)?\s*(?<![a-zA-Z])([dthl])\s*(\d+)?/gi));
            for (const tok of tokens) {
                labyrinthLetters.push((tok[3] || "").toLowerCase());
            }
        }
        if (params.systemCode === SYSTEM_CODE_LOOKUP.ss) {
            const tokens = Array.from(original.matchAll(/([+-])?\s*(\d+)?\s*(?<![a-zA-Z])([eyfgpbdt])/gi));
            for (const tok of tokens) {
                ssLetters.push((tok[3] || "").toLowerCase());
            }
        }
    }
    // Svärdets Sång: delegate to legacy post to mirror push/ones behavior exactly
    if (params.systemCode === SYSTEM_CODE_LOOKUP.ss && params.bridge?.post) {
        const groups = yearZeroGroups(canonical);
        if (groups.length === 0) {
            return { ok: false, status: 400, error: "No dice to roll" };
        }
        const rndValues = [];
        const statSegments = [];
        const setSegments = [];
        for (const group of groups) {
            const match = group.match(/^(\d+)([a-z])(\d+)$/i);
            if (!match) {
                return { ok: false, status: 400, error: `Unsupported Year Zero group '${group}'` };
            }
            const count = Number(match[1]);
            const sides = Number(match[3]);
            const letter = (match[2] || "t").toLowerCase();
            const roll = params.rngService.rollDice(count, sides);
            rndValues.push(...roll.values);
            const joined = roll.values.length > 0 ? roll.values.join(",") : "0";
            statSegments.push(`${sides}:${joined}`);
            setSegments.push(`${count}${letter}${sides}:${joined}`);
        }
        const statsString = `${statSegments.join(".")}|${setSegments.join(".")}`;
        const postInput = original;
        const postResult = params.bridge.post(params.systemCode, postInput, rndValues);
        if (postResult && postResult.length >= 2) {
            const exprOut = postResult[0];
            const mathOut = postResult[1];
            const noteOut = postResult[2] ?? "";
            const totalPost = evaluateArithmeticExpression(mathOut) ?? Number(mathOut) ?? 0;
            // SS/Labyrinth: Use Delphi format with "=4 = 5" placeholder
            const legacyLine = `${params.systemCode}#${params.timestamp} -  ${canonical}_${postInput}=4 = 5 #${statsString} # ${params.sanitizedPlayer}`;
            return { ok: true, legacyLine };
        }
        return { ok: false, status: 500, error: "Failed to format SS result" };
    }
    const groups = yearZeroGroups(canonical);
    if (groups.length === 0) {
        return { ok: false, status: 400, error: "No dice to roll" };
    }
    const statSegments = [];
    const setSegments = [];
    let totalSuccesses = 0;
    let generalSum = 0;
    const breakdownParts = [];
    let ssOnesEY = 0;
    let ssOnesPB = 0;
    let ssLetterEY;
    let ssLetterPB;
    const ssRndValues = [];
    for (let gi = 0; gi < groups.length; gi += 1) {
        const group = groups[gi];
        const match = group.match(/^(\d+)([a-z])(\d+)$/i);
        if (!match) {
            return { ok: false, status: 400, error: `Unsupported Year Zero group '${group}'` };
        }
        const count = Number(match[1]);
        const sides = Number(match[3]);
        if (!Number.isFinite(count) || !Number.isFinite(sides) || count <= 0 || sides <= 0) {
            return { ok: false, status: 400, error: `Invalid dice specification '${group}'` };
        }
        const roll = params.rngService.rollDice(count, sides);
        const joined = roll.values.length > 0 ? roll.values.join(",") : "0";
        const letter = match[2].toLowerCase();
        const originalLetter = (params.systemCode === SYSTEM_CODE_LOOKUP.ss ? ssLetters[gi] : undefined) || labyrinthLetters[gi] || letter;
        const isHighLow = originalLetter === "h" || originalLetter === "l";
        const isGeneral = letter === "d" || letter === "t";
        const isSsSystem = params.systemCode === SYSTEM_CODE_LOOKUP.ss;
        const calcSsSuccess = (v, s) => {
            if (s <= 6)
                return v === s ? 1 : 0;
            if (v >= 12)
                return 4;
            if (v >= 10)
                return 3;
            if (v >= 8)
                return 2;
            if (v >= 6)
                return 1;
            return 0;
        };
        ssRndValues.push(...roll.values);
        if (isHighLow) {
            const selected = originalLetter === "h" ? Math.max(...roll.values) : Math.min(...roll.values);
            generalSum += selected;
            breakdownParts.push(roll.values.length > 1 ? `(${roll.values.join("+")})` : `${selected}`);
        }
        else if (isSsSystem) {
            const successes = roll.values.reduce((sum, v) => sum + calcSsSuccess(v, sides), 0);
            totalSuccesses += successes;
            const ones = roll.values.filter((v) => v === 1).length;
            if (ones > 0) {
                if (originalLetter === "e" || originalLetter === "y") {
                    ssOnesEY -= ones;
                    ssLetterEY = originalLetter;
                }
                if (originalLetter === "p" || originalLetter === "b") {
                    ssOnesPB -= ones;
                    ssLetterPB = originalLetter;
                }
            }
            breakdownParts.push(roll.values.length > 1 ? `(${roll.values.join("+")})` : `${roll.values[0] ?? 0}`);
        }
        else if (isGeneral) {
            const sum = roll.values.reduce((sum, value) => sum + value, 0);
            generalSum += sum;
            breakdownParts.push(roll.values.length > 1 ? `(${roll.values.join("+")})` : `${sum}`);
        }
        else {
            const successes = roll.values.filter((value) => value === sides).length;
            totalSuccesses += successes;
            breakdownParts.push(roll.values.length > 1 ? `(${roll.values.join("+")})` : `${roll.values[0] ?? 0}`);
        }
        statSegments.push(`${sides}:${joined}`);
        setSegments.push(`${count}${letter}${sides}:${joined}`);
    }
    const statsPart = statSegments.join(".");
    const setsPart = setSegments.join(".");
    const statsString = `${statsPart}|${setsPart}`;
    const providedDisplay = params.displayExpression ?? params.diceExpr;
    const baseDisplayExpr = (providedDisplay && providedDisplay.includes("_") ? providedDisplay.slice(providedDisplay.lastIndexOf("_") + 1) : providedDisplay) ||
        original ||
        params.diceExpr ||
        `${canonical}_${original}`;
    const labeledExpr = resolveDisplayExpression(baseDisplayExpr, baseDisplayExpr, params.labelInfo);
    const total = totalSuccesses + generalSum;
    const breakdown = breakdownParts.join("+") || "0";
    const noteParts = [];
    if (params.systemCode === SYSTEM_CODE_LOOKUP.ss) {
        if (ssOnesEY < 0)
            noteParts.push(`${ssLetterEY ?? "e"}=${ssOnesEY}`);
        if (ssOnesPB < 0)
            noteParts.push(`${ssLetterPB ?? "p"}=${ssOnesPB}`);
    }
    const noteSuffix = noteParts.length > 0 ? ` "${noteParts.join(", ")}"` : "";
    // If SS and we have a bridge with post, let the legacy post formatter build the output (handles push)
    if (params.systemCode === SYSTEM_CODE_LOOKUP.ss && params.bridge?.post) {
        const displayRaw = params.displayExpression ?? params.diceExpr ?? providedDisplay ?? canonical;
        const postInput = displayRaw.includes("_") ? displayRaw.slice(displayRaw.lastIndexOf("_") + 1) : displayRaw;
        const postResult = params.bridge.post(params.systemCode, postInput, ssRndValues);
        if (postResult && postResult.length >= 2) {
            const exprOut = postResult[0];
            const mathOut = postResult[1];
            const noteOut = postResult[2] ?? "";
            const totalPost = evaluateArithmeticExpression(mathOut) ?? Number(mathOut) ?? 0;
            // SS/Labyrinth: Use Delphi format with "=4 = 5" placeholder
            const legacyLine = `${params.systemCode}#${params.timestamp} -  ${canonical}_${postInput}=4 = 5 #${statsString} # ${params.sanitizedPlayer}`;
            return { ok: true, legacyLine };
        }
    }
    // M0/SS/Labyrinth: Use Delphi format with "=4 = 5" placeholder
    // The client parses this, extracts dice values from stats, and recalculates the result
    const legacyLine = `${params.systemCode}#${params.timestamp} -  ${canonical}_${original}=4 = 5 #${statsString} # ${params.sanitizedPlayer}`;
    return { ok: true, legacyLine };
}
function stripOuterParentheses(expr) {
    let working = expr.trim();
    while (working.startsWith("(") && working.endsWith(")")) {
        let depth = 0;
        let balanced = true;
        // Check if the outer parentheses are actually matching
        for (let i = 0; i < working.length - 1; i++) {
            if (working[i] === "(") depth++;
            else if (working[i] === ")") depth--;
            if (depth === 0) {
                balanced = false;
                break;
            }
        }
        if (balanced) {
            working = working.slice(1, -1).trim();
        } else {
            break;
        }
    }
    return working;
}

function rollArithmeticWithDice(expr, rngService) {
    let run;
    try { run = compileArithmetic(maskRollComments(expr), true); }
    catch (error) { if (error instanceof RollExpressionError) return undefined; throw error; }
    return run(rngService);
}
function normalizeYearZeroExpression(diceExpr, systemCode, bridge) {
    const hasCanonicalPrefix = diceExpr.includes("_");
    if (hasCanonicalPrefix) {
        const separatorIndex = diceExpr.lastIndexOf("_");
        if (separatorIndex <= 0 || separatorIndex === diceExpr.length - 1) {
            return { ok: false, status: 400, error: "Malformed Year Zero expression" };
        }
        return {
            ok: true,
            canonical: diceExpr.slice(0, separatorIndex),
            original: diceExpr.slice(separatorIndex + 1),
        };
    }
    const preResult = bridge.pre(systemCode, diceExpr);
    if (!preResult) {
        return { ok: false, status: 500, error: "Year Zero parser unavailable" };
    }
    if (/syntax error/i.test(preResult)) {
        return { ok: false, status: 400, error: preResult.replace(/^.*(Syntax error.*)$/i, "$1") || "Syntax error" };
    }
    const separatorIndex = preResult.indexOf("_");
    if (separatorIndex === -1) {
        return { ok: false, status: 400, error: "Unable to normalize Year Zero expression" };
    }
    return {
        ok: true,
        canonical: preResult.slice(0, separatorIndex),
        original: preResult.slice(separatorIndex + 1),
    };
}
function evaluateD6SpecialNote(values, sides, rngService) {
    if (values.length === 0)
        return undefined;
    const sixes = values.filter((value) => value === sides).length;
    const ones = values.filter((value) => value === 1).length;
    const total = values.length;
    if (total === 1 && sixes === 1) {
        const extra = rngService.rollDice(1, sides).values[0];
        if (extra === sides) {
            return `Impail! (Ekstra 1t6=${extra})`;
        }
        return `(NESTEN impail, ekstra 1t6=${extra})`;
    }
    if (total === 2 && sixes === 2) {
        return "Impail!";
    }
    if (total >= 3 && sixes >= 3) {
        return "Impail!";
    }
    if ((total + 1) / 2 <= ones) {
        return "Fummel!";
    }
    return undefined;
}
function normalizeD6Expression(input) {
    const sanitized = input.replace(/\s+/g, "");
    if (!sanitized)
        return undefined;
    const zeroAdjusted = sanitized.replace(/([+-]?)0[dt]6/gi, (_match, prefix) => `${prefix}(1t6-3)`);
    const working = zeroAdjusted;
    let dieLetter;
    let replaced = "";
    let lastIndex = 0;
    const dicePattern = /([+-]?)(\d*)[dt](\d*)/gi;
    let match;
    while ((match = dicePattern.exec(working)) !== null) {
        if (match[0].length === 0) {
            dicePattern.lastIndex++;
            continue;
        }
        replaced += working.slice(lastIndex, match.index);
        const sign = match[1] === "-" ? "-" : "+";
        const count = match[2] && match[2].length > 0 ? Number(match[2]) : 1;
        const sides = match[3] && match[3].length > 0 ? Number(match[3]) : 6;
        if (!Number.isFinite(count) || count < 1 || !Number.isFinite(sides) || sides !== 6) {
            return undefined;
        }
        if (!dieLetter) {
            const letterMatch = match[0].match(/[dt]/i);
            dieLetter = letterMatch ? letterMatch[0] : "t";
        }
        const averageContribution = count * 3;
        replaced += `${sign}${averageContribution}`;
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex === 0) {
        return undefined;
    }
    replaced += working.slice(lastIndex);
    const evalTarget = replaced.startsWith("+") ? replaced.slice(1) : replaced;
    let totalValue = evaluateArithmeticExpression(evalTarget);
    if (totalValue === undefined) {
        const tokens = sanitized.match(/([+-]?[^+-]+)/g);
        if (!tokens)
            return undefined;
        let fallbackTotal = 0;
        for (const rawToken of tokens) {
            if (!rawToken)
                continue;
            const sign = rawToken.startsWith("-") ? -1 : 1;
            const token = rawToken.startsWith("+") || rawToken.startsWith("-") ? rawToken.slice(1) : rawToken;
            const diceMatch = token.match(/^(\d*)[dt](\d*)$/i);
            if (diceMatch) {
                const count = diceMatch[1] ? Number(diceMatch[1]) : 1;
                const sides = diceMatch[2] ? Number(diceMatch[2]) : 6;
                if (!Number.isFinite(count) || count < 1 || !Number.isFinite(sides) || sides !== 6) {
                    return undefined;
                }
                fallbackTotal += sign * count * 3;
                continue;
            }
            const numeric = Number(token);
            if (!Number.isFinite(numeric))
                return undefined;
            fallbackTotal += sign * numeric;
        }
        totalValue = fallbackTotal;
    }
    if (!dieLetter) {
        dieLetter = "t";
    }
    let normalizedDice = Math.floor(totalValue / 3);
    let remainder = totalValue - normalizedDice * 3;

    // Special handling for exactly 0 dice (0t6 -> 1t6-3)
    if (normalizedDice === 0) {
        normalizedDice = 1;
        remainder = totalValue - 3;
    }

    const diceExpression = `${normalizedDice}${dieLetter}6`;
    const parts = [diceExpression];
    if (remainder !== 0) {
        parts.push(remainder > 0 ? `+${remainder}` : `${remainder}`);
    }
    return { expression: diceExpression, fullExpression: parts.join(""), constant: remainder };
}
function evaluateArithmeticExpression(input) {
    try { return compileArithmetic(input, false)().total; }
    catch (error) { if (error instanceof RollExpressionError) return undefined; throw error; }
}
function formatNumber(value) {
    return Number.isInteger(value) ? value.toString() : value.toFixed(2).replace(/\.?0+$/, "");
}
function evaluateGurpsSpecialNote(sum, skill) {
    if (typeof skill === "number" && Number.isFinite(skill)) {
        if (sum <= 4)
            return "Impail!";
        if (sum === 5 && skill >= 15)
            return "Impail!";
        if (sum === 6 && skill >= 16)
            return "Impail!";
        if (sum === 14 && skill <= 4)
            return "Fummel!";
        if (sum === 15 && skill <= 5)
            return "Fummel!";
        if (sum === 16 && skill <= 6)
            return "Fummel!";
        if (sum === 17)
            return skill <= 15 ? "Fummel!" : "(Bom, ikke fummel)";
        if (sum === 18)
            return "Fummel!";
        return undefined;
    }
    if (sum <= 4)
        return "Impail!";
    if (sum === 5)
        return "(Impail om FV er 15 eller mer)";
    if (sum === 6)
        return "(Impail om FV er 16 eller mer)";
    if (sum === 14)
        return "(Fummel om FV er 4 eller mindre)";
    if (sum === 15)
        return "(Fummel om FV er 5 eller mindre)";
    if (sum === 16)
        return "(Fummel om FV er 6 eller mindre)";
    if (sum === 17)
        return "(Fummel FV 7-15, Bom om FV er 16 eller mer)";
    if (sum === 18)
        return "Fummel!";
    return undefined;
}
function parseGurpsExpression(input) {
    const trimmed = input.trim();
    const sanitized = trimmed.replace(/\s+/g, "");
    const match = sanitized.match(/^-3([dt])6([+\-].+)$/i);
    if (!match)
        return undefined;
    const letter = match[1];
    const offset = evaluateArithmeticExpression(match[2]);
    if (offset === undefined)
        return undefined;
    return { value: offset, label: formatNumber(offset), letter, displayExpr: trimmed };
}
function parseMutantExpression(input) {
    const sanitized = input.replace(/\s+/g, "");
    const match = sanitized.match(/^-1?([dt])100([+\-].+)$/i);
    if (!match)
        return undefined;
    const letter = match[1];
    const offset = evaluateArithmeticExpression(match[2]);
    if (offset === undefined)
        return undefined;
    return { value: offset, label: formatNumber(offset), letter, displayExpr: input.trim() };
}
function evaluateMutantSpecialNote(roll, skill) {
    if (!Number.isFinite(roll) || roll <= 0 || roll > 100)
        return undefined;
    if (typeof skill === "number" && Number.isFinite(skill)) {
        if (roll > 95) {
            if (roll === 96 && skill <= 15)
                return "Fummel!";
            if (roll === 97 && skill <= 35)
                return "Fummel!";
            if (roll === 98 && skill <= 55)
                return "Fummel!";
            if (roll === 99)
                return skill <= 75 ? "Fummel!" : "Misslyket uansett.";
            if (roll === 100)
                return "Fummel!";
        }
        if (roll <= skill / 10) {
            return "Impail!";
        }
        return undefined;
    }
    const parts = [];
    if (roll > 95) {
        if (roll === 96)
            parts.push("(Fummel om FV er 15 eller mindre)");
        else if (roll === 97)
            parts.push("(Fummel om FV er 35 eller mindre)");
        else if (roll === 98)
            parts.push("(Fummel om FV er 55 eller mindre)");
        else if (roll === 99)
            parts.push("(Fummel om FV er 75 eller mindre, misslyket uansett)");
        else if (roll === 100)
            parts.push("Fummel!");
    }
    if (roll < 20) {
        const threshold = Math.max(0, Math.round(roll * 10) - 5);
        parts.push(`(Impail om FV er ${threshold} eller større)`);
    }
    if (parts.length === 0)
        return undefined;
    return parts.join(" ");
}
function rollWodDice(count, target, subtractOnes, rngService) {
    const values = [];
    let successes = 0;
    let tenRolled = false;
    let rollsRemaining = Math.max(1, Math.floor(count));
    checkRollCount(rollsRemaining);
    while (rollsRemaining > 0) {
        const roll = rngService.rollDice(1, 10).values[0];
        values.push(roll);
        if (roll >= target) {
            successes += 1;
        }
        if (subtractOnes && roll === 1) {
            successes -= 1;
        }
        if (roll === 10) {
            tenRolled = true;
            rollsRemaining += 1;
        }
        rollsRemaining -= 1;
    }
    const fumble = subtractOnes && successes < 0 && !tenRolled;
    return { values, successes, fumble };
}
function formatMutantSimpleResult(params) {
    const rollValue = params.value;
    const total = params.skillValue - rollValue;
    const noteSuffix = params.note ? ` ${params.note}` : "";
    const displayExpr = params.displayExpr || `-1${params.diceLetter}100+${params.skillLabel}`;
    return `${params.systemCode}#${params.timestamp} -  ${displayExpr}=-${rollValue}+${params.skillLabel} = ${formatNumber(total)}${noteSuffix} # 100:${rollValue}|1t100:${rollValue} # ${params.player}`;
}
function parseTlExpression(input) {
    const trimmed = input.trim();
    const sanitized = trimmed.replace(/\s+/g, "");
    const match = sanitized.match(/^-1([dt])20([+\-].+)$/i);
    if (!match)
        return undefined;
    const offset = evaluateArithmeticExpression(match[2]);
    if (offset === undefined)
        return undefined;
    return { value: offset, label: formatNumber(offset), displayExpr: trimmed };
}
function evaluateTlSpecialNote(roll, skill) {
    if (!Number.isFinite(roll) || roll <= 0 || roll > 20)
        return undefined;
    if (typeof skill === "number" && Number.isFinite(skill)) {
        if (roll <= skill - 10 && roll !== 1) {
            return "Impail! (IKKE ekstra erf)";
        }
        if (roll >= skill + 10 && roll !== 20) {
            return "Fummel! (IKKE ekstra erf)";
        }
    }
    if (roll === 1)
        return "Impail! (1 ekstra erf)";
    if (roll === 20)
        return "Fummel! (1 ekstra erf)";
    return undefined;
}
function formatTlSimpleResult(params) {
    const rollValue = params.value;
    const total = params.skillValue - rollValue;
    const noteSuffix = params.note ? ` ${params.note}` : "";
    return `${params.systemCode}#${params.timestamp} -  ${params.displayExpr}=-${rollValue}+${params.skillLabel} = ${formatNumber(total)}${noteSuffix} # 20:${rollValue}|1t20:${rollValue} # ${params.player}`;
}
function formatLoopResult(systemCode, timestamp, diceValues, constantOffset, sanitizedPlayer, expression) {
    const sorted = [...diceValues].sort((a, b) => a - b);
    const successes = diceValues.filter((value) => value === 6).length + constantOffset;
    const baseBreakdown = sorted.length > 0 ? sorted.map((value) => value.toString()).join("+") : "0";
    const diceSegment = sorted.length > 1 ? `(${baseBreakdown})` : baseBreakdown;
    const breakdown = constantOffset !== 0 ? `${diceSegment}${constantOffset > 0 ? `+${constantOffset}` : constantOffset}` : diceSegment;
    const statsValues = sorted.length > 0 ? sorted.join(",") : "0";
    return `${systemCode}#${timestamp} -  ${expression}=${breakdown} = ${successes} # 6:${statsValues}|${diceValues.length}t6:${statsValues} # ${sanitizedPlayer}`;
}
function rollLoopD66(digits, rngService) {
    checkRollCount(digits);
    const rolls = [];
    let value = 0;
    let multiplier = 1;
    for (let i = 0; i < digits; i += 1) {
        const roll = rngService.rollDice(1, 6).values[0];
        rolls.push(roll);
        value += roll * multiplier;
        multiplier *= 10;
    }
    return { rolls, value };
}
function parseLoopD66Expression(expr) {
    let trimmed = expr.trim();
    while (trimmed.startsWith("(") && trimmed.endsWith(")")) {
        trimmed = trimmed.slice(1, -1).trim();
    }
    const match = trimmed.match(/^(\d+)?\s*[dt]\s*(6{2,})$/i);
    if (!match)
        return undefined;
    const countPrefix = match[1] ? Number(match[1]) : 1;
    if (!Number.isFinite(countPrefix) || countPrefix !== 1)
        return undefined;
    const digits = match[2]?.length ?? 0;
    return digits >= 2 ? digits : undefined;
}
function parseD66Detail(expr) {
    if (!expr)
        return undefined;
    const matches = Array.from(expr.matchAll(/([dt])[^(]*?(6{2,})/gi));
    if (!matches || matches.length === 0)
        return undefined;
    const last = matches[matches.length - 1];
    const letter = (last[1] || "").toLowerCase() === "d" ? "d" : "t";
    const digits = last[2]?.length ?? 0;
    if (digits < 2)
        return undefined;
    return { digits, letter };
}
function formatD66Label(sourceExpr, digits) {
    if (sourceExpr) {
        const matches = Array.from(sourceExpr.matchAll(/([dt])[^(]*6{2,}/gi));
        if (matches.length > 0) {
            const last = matches[matches.length - 1];
            const letter = (last[1] || "").toLowerCase();
            const chosen = letter === "d" ? "d" : "t";
            return `${chosen}${"6".repeat(digits)}`;
        }
    }
    return `t${"6".repeat(digits)}`;
}
function parseLoopDiceAndConstant(expr) {
    const sanitized = expr.replace(/\s+/g, "");
    if (!sanitized)
        return { count: 1, constant: 0 };
    if (/[^0-9dtDT+-]/.test(sanitized))
        return undefined;
    let index = 0;
    let totalDice = 0;
    let constant = 0;
    while (index < sanitized.length) {
        let sign = 1;
        const char = sanitized[index];
        if (char === "+") {
            sign = 1;
            index += 1;
        }
        else if (char === "-") {
            sign = -1;
            index += 1;
        }
        const diceMatch = sanitized.slice(index).match(/^(\d+)?[dt](\d*)/i);
        if (diceMatch) {
            const count = diceMatch[1] ? Number(diceMatch[1]) : 1;
            const sides = diceMatch[2] ? Number(diceMatch[2]) : 6;
            if (!Number.isFinite(count) || count < 0)
                return undefined;
            if (!Number.isFinite(sides) || (diceMatch[2] && sides !== 6))
                return undefined;
            totalDice += sign * Math.floor(count);
            index += diceMatch[0].length;
            continue;
        }
        const numMatch = sanitized.slice(index).match(/^\d+/);
        if (numMatch) {
            const value = Number(numMatch[0]);
            constant += sign * value;
            index += numMatch[0].length;
            continue;
        }
        return undefined;
    }
    // If no dice were found (only constants), return undefined to treat as math only
    if (totalDice < 1)
        return undefined;
    return { count: totalDice, constant };
}
function formatGurpsSimpleResult(params) {
    const sorted = [...params.values].sort((a, b) => a - b);
    const breakdown = sorted.map((value) => value.toString()).join("+");
    const statsValues = sorted.join(",");
    const sum = sorted.reduce((total, value) => total + value, 0);
    const total = params.skillValue - sum;
    const noteSuffix = params.note ? ` ${params.note}` : "";
    const displayExpr = params.displayExpr || `-3${params.diceLetter}6+${params.skillLabel}`;
    return `${params.systemCode}#${params.timestamp} -  ${displayExpr}=-(${breakdown})+${params.skillLabel} = ${formatNumber(total)}${noteSuffix} # 6:${statsValues}|3t6:${statsValues} # ${params.player}`;
}
/**
 * Get client IP from request (handles proxies via X-Forwarded-For)
 */
function getClientIp(req): string {
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Create user home directory with Linux-style structure
 * Creates: {usersRoot}/{username}/public_html/
 */
function ensureUserHomeDir(usersRoot: string | undefined, username: string): void {
    if (!usersRoot || !username) return;
    // Sanitize username for filesystem (prevent path traversal)
    const safeName = username.replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safeName || safeName === "." || safeName === "..") return;
    const homeDir = path.join(usersRoot, safeName);
    const publicHtml = path.join(homeDir, "public_html");
    try {
        if (!fs.existsSync(publicHtml)) {
            fs.mkdirSync(publicHtml, { recursive: true });
            console.log("[users] Created home directory");
        }
    } catch (err) {
        console.error("[users] Home directory creation failed");
    }
}

/**
 * Resolve a user-relative or cross-user path (~username/...) to an absolute path.
 * Returns null if the path is invalid or escapes the usersRoot.
 */
function resolveUserPath(usersRoot: string, requestingUser: string, relPath: string): { absolutePath: string; homeOwner: string; userHome: string } | null {
    const rawPath = String(relPath || "").replace(/\0/g, "").replace(/\\/g, "/");
    const sanitized = rawPath
        .split("/")
        .filter(segment => segment !== "" && segment !== "." && segment !== "..")
        .join("/");

    if (sanitized.startsWith("~")) {
        // Cross-user path: ~username/subpath
        const slashIdx = sanitized.indexOf("/");
        const targetUser = slashIdx > 0 ? sanitized.substring(1, slashIdx) : sanitized.substring(1);
        const subPath = slashIdx > 0 ? sanitized.substring(slashIdx + 1) : "";
        const safeName = targetUser.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!safeName || safeName === "." || safeName === "..") return null;
        const userHome = path.join(usersRoot, safeName);
        const absolutePath = path.resolve(userHome, subPath);
        if (!absolutePath.startsWith(usersRoot)) return null;
        return { absolutePath, homeOwner: safeName, userHome };
    } else {
        // Own home directory
        const safeName = requestingUser.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!safeName || safeName === "." || safeName === "..") return null;
        const userHome = path.join(usersRoot, safeName);
        const absolutePath = path.resolve(userHome, sanitized);
        if (!absolutePath.startsWith(userHome)) return null;
        return { absolutePath, homeOwner: safeName, userHome };
    }
}

/**
 * Check if user is logged in (either as player or GM)
 * Returns true if authenticated, false otherwise (sends 401 response)
 */
function ensureSessionAuth(req, res) {
    if (req.session?.isGM || req.session?.isPlayer) {
        return true;
    }
    if (isLegacyTestAuthBypass(req)) {
        const testUser = singleQueryValue(req.query?.navn) || "legacy-test";
        req.session.isPlayer = true;
        req.session.isGM = false;
        req.session.username = req.session.username || testUser;
        req.session.displayName = req.session.displayName || testUser;
        return true;
    }
    console.log("[auth] No valid session");
    res.status(401).type("text/plain").send("Login required / Innlogging kreves");
    return false;
}

function isLegacyTestAuthBypass(req): boolean {
    if (process.env.NODE_ENV !== "test") {
        return false;
    }
    const kom = singleQueryValue(req.query?.kom).toUpperCase();
    if (process.env.TSIM_TEST_ALLOW_LEGACY_DICE_UNAUTH === "true" && (kom === "RND" || (!kom && req.query?.terning !== undefined))) {
        return true;
    }
    return process.env.TSIM_TEST_ALLOW_LEGACY_STATUS_UNAUTH === "true" && kom === "U";
}

function singleQueryValue(value): string {
    if (Array.isArray(value)) {
        return String(value[0] ?? "").trim();
    }
    return String(value ?? "").trim();
}

/**
 * Check if user is logged in as GM (session-based only, no password fallback)
 * Returns true if GM session, false otherwise (sends 401/403 response)
 */
function ensureGmSession(req, res) {
    if (!req.session?.isGM && !req.session?.isPlayer) {
        console.log("[auth] No valid administrator session");
        res.status(401).type("text/plain").send("Login required / Innlogging kreves");
        return false;
    }
    if (!hasKeeperSessionAccess(req)) {
        console.log("[auth] Keeper access denied");
        res.status(403).type("text/plain").send("GM access required / Kun Keeper har tilgang");
        return false;
    }
    return true;
}

/**
 * @deprecated Use ensureGmSession instead - this function allows password bypass
 */
function ensureGmAuthorized(req, res, gmPassword) {
    // Now just delegates to session-based auth (password bypass removed)
    return ensureGmSession(req, res);
}
const DEFAULT_OPTIONS = {
    legacyIndex: "",
    legacySlIndex: "",
    gmPassword: undefined,
    defaultGmName: undefined,
    yearZeroBridge: undefined,
    tokenService: undefined,
    tokenLibrary: undefined,
    audioEntropyService: undefined,
    refreshTokenStore: undefined,
    journeyAuditService: undefined,
    verifiableEntropyCoordinator: undefined,
    shakeEntropyService: undefined,
    rollLogService: undefined,
    vttFeaturesEnabled: true,
    dataRoot: "./data",
    usersRoot: undefined,
};
// User storage for authentication
const users = new Map(); // username -> { username, passwordHash, displayName, isSL, isGM }

// User persistence file path (relative to data directory)
let usersFilePath = "./data/users.json";

// ---- Game GM system ----
interface GameData {
    system: number;
    gm: string;
    players: Record<string, "invited" | "accepted">;
    broadcast: Record<string, string[]>; // fromUser -> [toUser1, toUser2, ...]
    broadcastInitialized?: boolean; // true once GM has explicitly configured broadcast (prevents re-auto-enable)
    created: string;
    defaultSheet?: { url: string; protect: string }; // optional default character sheet
}
const games = new Map<string, GameData>();
const gameBackupOperations = new Set<string>();
let gameMetadataRestoreCommitInProgress = false;
let gamesFilePath = "./data/games.json";
let activeGamesFilePath = "./data/active-games.json";
// In-memory: which game each user has "entered" (username -> gameName)
const activeGames = new Map<string, string>();
// Epoch of the transaction that last changed each active game. Older GAMEENTER
// requests cannot overwrite a newer game/room switch that already reached TSim.
const activeGameSessionEpochs = new Map<string, number>();
const activeGameSessionSources = new Map<string, string>();
interface PendingGameSessionSwitch {
    gameName: string;
    sessionEpoch: number;
    sessionSource: string;
    operationId: string;
    journeyId: string;
    preparedAt: number;
    timedOutAt: number;
}
const pendingGameSessionSwitches = new Map<string, PendingGameSessionSwitch>();
const PENDING_GAME_SESSION_TTL_MS = 90 * 1000;
const PENDING_GAME_SESSION_PURGE_MS = 120 * 1000;
let gameSessionJourneyAuditService: any = null;

function reapPendingGameSessionSwitches(now = Date.now()): void {
    for (const [username, pending] of pendingGameSessionSwitches) {
        const ageMs = now - pending.preparedAt;
        if (ageMs >= PENDING_GAME_SESSION_TTL_MS && !pending.timedOutAt) {
            pending.timedOutAt = now;
            recordJourney(gameSessionJourneyAuditService, {
                journeyId: pending.journeyId,
                stage: "failed",
                source: "server",
                outcome: "timeout",
                username,
                operationId: pending.operationId,
                sessionEpoch: pending.sessionEpoch,
                elapsedMs: ageMs,
                code: "GAME_SWITCH_TIMEOUT",
            });
        }
        if (ageMs >= PENDING_GAME_SESSION_PURGE_MS) pendingGameSessionSwitches.delete(username);
    }
}

const pendingGameSessionReaper = setInterval(reapPendingGameSessionSwitches, 15_000);
pendingGameSessionReaper.unref?.();

function getGameSessionSwitchDiagnostics(now = Date.now()) {
    reapPendingGameSessionSwitches(now);
    const pending = [...pendingGameSessionSwitches.values()];
    return {
        pendingCount: pending.length,
        staleCount: pending.filter((entry) => entry.timedOutAt > 0).length,
        oldestAgeMs: pending.reduce((max, entry) => Math.max(max, now - entry.preparedAt), 0),
    };
}

function setGamesFilePath(dataRoot: string): void {
    gamesFilePath = path.join(dataRoot, "games.json");
    activeGamesFilePath = path.join(dataRoot, "active-games.json");
}

// Protect established stores from being overwritten after missing or incomplete reads.
//   1. Never persist an empty user set (SL is always ensured, so 0 is always a bug).
//   2. Back up any store file before overwriting it with fewer entries.
//   3. If the store was previously established but comes up empty/missing/corrupt,
//      refuse to re-initialize over it — enter read-only "safe mode" and log loudly.
let storeSafeMode = false;
let usersFileLoadOutcome: "ok-nonempty" | "ok-empty" | "missing" | "error" = "missing";
let gamesSafeMode = false;
// Note: a valid empty games object ({}) is legitimate (all games deleted), so games
// only distinguish parseable ("ok") from missing/corrupt — no "empty" special-case.
let gamesFileLoadOutcome: "ok" | "missing" | "error" = "missing";

function storeEstablishedMarkerPath(): string {
    return path.join(path.dirname(usersFilePath), ".tsim-store-established");
}

function markStoreEstablished(): void {
    try {
        fs.writeFileSync(storeEstablishedMarkerPath(), new Date().toISOString(), "utf-8");
    } catch { /* best effort — marker is an optimization, not a hard dependency */ }
}

function gamesEstablishedMarkerPath(): string {
    return path.join(path.dirname(gamesFilePath), ".tsim-games-established");
}

function markGamesEstablished(): void {
    try {
        fs.writeFileSync(gamesEstablishedMarkerPath(), new Date().toISOString(), "utf-8");
    } catch { /* best effort */ }
}

function countPersistedEntries(raw: string): number {
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.length;
        if (parsed && typeof parsed === "object") return Object.keys(parsed).length;
    } catch { /* unparseable → treat as 0 so any real content still triggers a backup */ }
    return 0;
}

// Copies filePath to a timestamped .bak when the on-disk file currently holds more
// entries than we are about to write. Best-effort; never throws into the caller.
function backupBeforeShrink(filePath: string, newCount: number): void {
    try {
        if (!fs.existsSync(filePath)) return;
        const existingCount = countPersistedEntries(fs.readFileSync(filePath, "utf-8"));
        if (existingCount > newCount) {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            // Guarantee a unique filename even if two shrinks land in the same
            // millisecond, so an earlier backup is never overwritten.
            let bak = `${filePath}.shrink-${stamp}.bak`;
            let n = 1;
            while (fs.existsSync(bak)) {
                bak = `${filePath}.shrink-${stamp}-${n}.bak`;
                n += 1;
            }
            fs.copyFileSync(filePath, bak);
            console.warn(`[safeguard] ${path.basename(filePath)} shrinking ${existingCount} -> ${newCount}; backed up to ${bak}`);
        }
    } catch (err) {
        console.warn(`[safeguard] backupBeforeShrink failed for ${filePath}:`, (err as Error).message);
    }
}

function loadGames(): void {
    try {
        games.clear();
        activeGames.clear();
        if (fs.existsSync(gamesFilePath)) {
            try {
                const data = fs.readFileSync(gamesFilePath, "utf-8");
                const parsed = JSON.parse(data);
                for (const [name, game] of Object.entries(parsed)) {
                    const g = game as GameData;
                    // Any game already persisted in JSON was explicitly configured at some point.
                    // Mark as initialized so GAMEENTER never auto-enables all→all on top of it.
                    if (!g.broadcastInitialized) {
                        g.broadcastInitialized = true;
                    }
                    games.set(name, g);
                }
                gamesFileLoadOutcome = "ok"; // parseable (a valid empty {} is legitimate)
                if (games.size > 0) {
                    markGamesEstablished();
                }
            } catch (parseErr) {
                gamesFileLoadOutcome = "error";
                console.error(`[game] games.json exists but failed to parse:`, (parseErr as Error).message);
            }
        } else {
            gamesFileLoadOutcome = "missing";
        }
        // Safeguard 3 (games): if the games store was previously established but the file
        // is now missing or corrupt, refuse to persist over it — enter safe mode. A valid
        // empty {} is "ok" and does NOT trip this (deleting all games is legitimate).
        if ((gamesFileLoadOutcome === "missing" || gamesFileLoadOutcome === "error")
            && fs.existsSync(gamesEstablishedMarkerPath())) {
            gamesSafeMode = true;
            console.error("========================================================================");
            console.error(`[game] SAFE MODE — games.json came up '${gamesFileLoadOutcome}' but the`);
            console.error("[game] games store was previously established. Refusing to overwrite it.");
            console.error("[game] Restore games.json from backup, then restart. To force a fresh");
            console.error(`[game] start, delete: ${gamesEstablishedMarkerPath()}`);
            console.error("========================================================================");
        }
        const loadedActive = loadActiveGames();
        if (!loadedActive) {
            activeGames.clear();
            if (games.size > 0) {
                console.warn("[game] Active-game state was unavailable; refusing to infer a game from membership order");
            }
            saveActiveGames();
        }
        console.log("[game] Loaded game state");
    } catch (err) {
        console.error(`[game] Failed to load games:`, err);
    }
}

function saveGames(): void {
    try {
        // Safeguard 3: don't persist during a suspicious empty-load event — either a
        // users-store loss (storeSafeMode) or a games-store loss (gamesSafeMode).
        if (storeSafeMode || gamesSafeMode) {
            console.error("[game] REFUSING to save games in safe mode.");
            return;
        }
        const dir = path.dirname(gamesFilePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const obj: Record<string, GameData> = {};
        for (const [name, game] of games) obj[name] = game;
        // Safeguard 2: back up before overwriting a larger set on disk. Games can
        // legitimately reach 0 (deleting the last game), so no never-empty rule here —
        // the pre-shrink backup keeps any such change recoverable.
        backupBeforeShrink(gamesFilePath, Object.keys(obj).length);
        fs.writeFileSync(gamesFilePath, JSON.stringify(obj, null, 2), "utf-8");
        if (Object.keys(obj).length > 0) {
            markGamesEstablished();
        }
    } catch (err) {
        console.error(`[game] Failed to save games:`, err);
    }
}

function isAcceptedGameMember(game: GameData | undefined, username: string): boolean {
    if (!game || !username) return false;
    return game.gm === username || game.players?.[username] === "accepted";
}

function normalizeActiveGamesPayload(parsed: any): Record<string, string> {
    if (!parsed || typeof parsed !== "object") return {};
    const source = parsed.activeGames && typeof parsed.activeGames === "object"
        ? parsed.activeGames
        : parsed;
    const result: Record<string, string> = {};
    for (const [username, rawGameName] of Object.entries(source)) {
        const user = String(username || "").trim();
        const gameName = String(rawGameName || "").trim().toLowerCase();
        if (user && gameName) {
            result[user] = gameName;
        }
    }
    return result;
}

function normalizeActiveGameEpochsPayload(parsed: any): Record<string, number> {
    if (!parsed || typeof parsed !== "object") return {};
    const source = parsed.sessionEpochs && typeof parsed.sessionEpochs === "object"
        ? parsed.sessionEpochs
        : {};
    const result: Record<string, number> = {};
    for (const [username, rawEpoch] of Object.entries(source)) {
        const user = String(username || "").trim();
        const epoch = Number(rawEpoch);
        if (user && Number.isSafeInteger(epoch) && epoch > 0) result[user] = epoch;
    }
    return result;
}

function normalizeActiveGameSourcesPayload(parsed: any): Record<string, string> {
    if (!parsed || typeof parsed !== "object") return {};
    const source = parsed.sessionSources && typeof parsed.sessionSources === "object"
        ? parsed.sessionSources
        : {};
    const result: Record<string, string> = {};
    for (const [username, rawSource] of Object.entries(source)) {
        const user = String(username || "").trim();
        const sessionSource = String(rawSource || "").trim().slice(0, 160);
        if (user && sessionSource) result[user] = sessionSource;
    }
    return result;
}

function parseSessionEpoch(value: unknown): number | null {
    const raw = String(value ?? "").trim();
    if (!raw) return null;
    const epoch = Number(raw);
    return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

function getPendingGameSessionSwitch(username: string): PendingGameSessionSwitch | null {
    const pending = pendingGameSessionSwitches.get(username) || null;
    if (!pending) return null;
    reapPendingGameSessionSwitches();
    return pending.timedOutAt ? null : pending;
}

function prepareGameSessionSwitch(username: string, gameName: string, sessionEpoch: number, sessionSource: string, operationId = "", journeyId = ""): boolean {
    const currentEpoch = activeGameSessionEpochs.get(username) || 0;
    const currentSource = activeGameSessionSources.get(username) || "";
    const pending = getPendingGameSessionSwitch(username);
    if (currentSource === sessionSource && currentEpoch && sessionEpoch < currentEpoch) return false;
    if (
        currentSource === sessionSource &&
        currentEpoch === sessionEpoch &&
        activeGames.get(username) !== gameName
    ) return false;
    if (pending && pending.sessionSource === sessionSource && sessionEpoch < pending.sessionEpoch) return false;
    if (pending && pending.sessionSource === sessionSource && pending.sessionEpoch === sessionEpoch && pending.gameName !== gameName) return false;
    if (pending && pending.sessionEpoch === sessionEpoch && pending.operationId && operationId && pending.operationId !== operationId) return false;
    pendingGameSessionSwitches.set(username, {
        gameName,
        sessionEpoch,
        sessionSource,
        operationId,
        journeyId,
        preparedAt: Date.now(),
        timedOutAt: 0,
    });
    return true;
}

function consumePreparedGameSessionSwitch(username: string, gameName: string, sessionEpoch: number, sessionSource: string, operationId = ""): boolean {
    const pending = getPendingGameSessionSwitch(username);
    if (!pending || pending.sessionEpoch !== sessionEpoch || pending.sessionSource !== sessionSource || pending.gameName !== gameName) return false;
    if (pending.operationId && operationId && pending.operationId !== operationId) return false;
    if (!setActiveGame(username, gameName, sessionEpoch, sessionSource)) return false;
    pendingGameSessionSwitches.delete(username);
    return true;
}

function abortPreparedGameSessionSwitch(username: string, gameName: string, sessionEpoch: number, sessionSource: string, operationId = ""): boolean {
    const pending = getPendingGameSessionSwitch(username);
    if (!pending) return true;
    if (pending.sessionSource !== sessionSource) return false;
    if (pending.sessionEpoch > sessionEpoch) return false;
    if (pending.sessionEpoch === sessionEpoch && pending.gameName !== gameName) return false;
    if (pending.sessionEpoch === sessionEpoch && pending.operationId && operationId && pending.operationId !== operationId) return false;
    pendingGameSessionSwitches.delete(username);
    return true;
}

function loadActiveGames(): boolean {
    try {
        if (!fs.existsSync(activeGamesFilePath)) return false;
        const parsed = JSON.parse(fs.readFileSync(activeGamesFilePath, "utf-8"));
        const snapshot = normalizeActiveGamesPayload(parsed);
        const epochSnapshot = normalizeActiveGameEpochsPayload(parsed);
        const sourceSnapshot = normalizeActiveGameSourcesPayload(parsed);
        activeGames.clear();
        activeGameSessionEpochs.clear();
        activeGameSessionSources.clear();
        let discarded = 0;
        for (const [username, gameName] of Object.entries(snapshot)) {
            const game = games.get(gameName);
            if (isAcceptedGameMember(game, username)) {
                activeGames.set(username, gameName);
                if (epochSnapshot[username]) activeGameSessionEpochs.set(username, epochSnapshot[username]);
                if (sourceSnapshot[username]) activeGameSessionSources.set(username, sourceSnapshot[username]);
            } else {
                discarded += 1;
            }
        }
        if (discarded > 0) {
            saveActiveGames();
            console.warn(`[game] Discarded ${discarded} stale active-game entr${discarded === 1 ? "y" : "ies"}`);
        }
        return true;
    } catch (err) {
        console.error(`[game] Failed to load active games:`, err);
        return false;
    }
}

function saveActiveGames(): void {
    let tempPath = "";
    let tempFd: number | null = null;
    try {
        const dir = path.dirname(activeGamesFilePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const active: Record<string, string> = {};
        const sessionEpochs: Record<string, number> = {};
        const sessionSources: Record<string, string> = {};
        for (const [username, gameName] of activeGames) {
            const game = games.get(gameName);
            if (isAcceptedGameMember(game, username)) {
                active[username] = gameName;
                const epoch = activeGameSessionEpochs.get(username);
                if (epoch) sessionEpochs[username] = epoch;
                const sessionSource = activeGameSessionSources.get(username);
                if (sessionSource) sessionSources[username] = sessionSource;
            }
        }
        const content = JSON.stringify({
            schema: "active-games.v2",
            updatedAt: new Date().toISOString(),
            activeGames: active,
            sessionEpochs,
            sessionSources
        }, null, 2);
        tempPath = `${activeGamesFilePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        tempFd = fs.openSync(tempPath, "w");
        fs.writeFileSync(tempFd, content, "utf-8");
        fs.fsyncSync(tempFd);
        fs.closeSync(tempFd);
        tempFd = null;
        fs.renameSync(tempPath, activeGamesFilePath);
        tempPath = "";
    } catch (err) {
        console.error(`[game] Failed to save active games:`, err);
    } finally {
        if (tempFd !== null) {
            try {
                fs.closeSync(tempFd);
            } catch {
                // Best effort cleanup after a failed write.
            }
        }
        if (tempPath) {
            try {
                fs.rmSync(tempPath, { force: true });
            } catch {
                // Best effort cleanup after a failed rename.
            }
        }
    }
}

function setActiveGame(
    username: string,
    gameName: string,
    sessionEpoch?: number | null,
    sessionSource?: string,
    allowSameEpochGameChange = false
): boolean {
    const incomingEpoch = sessionEpoch && Number.isSafeInteger(sessionEpoch) && sessionEpoch > 0
        ? sessionEpoch
        : null;
    const currentEpoch = activeGameSessionEpochs.get(username) || 0;
    const normalizedSource = String(sessionSource || "").trim().slice(0, 160);
    const currentSource = activeGameSessionSources.get(username) || "";
    if (incomingEpoch && currentEpoch && currentSource === normalizedSource && incomingEpoch < currentEpoch) return false;
    const previousGame = activeGames.get(username) || "";
    if (
        !allowSameEpochGameChange &&
        incomingEpoch &&
        incomingEpoch === currentEpoch &&
        currentSource === normalizedSource &&
        previousGame !== gameName
    ) return false;
    if (
        previousGame === gameName &&
        (!incomingEpoch || (incomingEpoch === currentEpoch && currentSource === normalizedSource))
    ) return true;
    activeGames.set(username, gameName);
    if (incomingEpoch) {
        activeGameSessionEpochs.set(username, incomingEpoch);
        if (normalizedSource) activeGameSessionSources.set(username, normalizedSource);
        else activeGameSessionSources.delete(username);
    } else if (previousGame !== gameName) {
        activeGameSessionEpochs.delete(username);
        activeGameSessionSources.delete(username);
    }
    saveActiveGames();
    return true;
}

function clearActiveGame(username: string, expectedGameName?: string, sessionEpoch?: number | null, sessionSource?: string): boolean {
    if (!username) return false;
    const incomingEpoch = sessionEpoch && Number.isSafeInteger(sessionEpoch) && sessionEpoch > 0
        ? sessionEpoch
        : null;
    const currentEpoch = activeGameSessionEpochs.get(username) || 0;
    const normalizedSource = String(sessionSource || "").trim().slice(0, 160);
    const currentSource = activeGameSessionSources.get(username) || "";
    if (incomingEpoch && normalizedSource && currentSource && currentSource !== normalizedSource) return false;
    if (incomingEpoch && currentEpoch && currentSource === normalizedSource && incomingEpoch < currentEpoch) return false;
    if (expectedGameName && activeGames.get(username) !== expectedGameName) return false;
    if (!activeGames.delete(username)) {
        if (!incomingEpoch) pendingGameSessionSwitches.delete(username);
        return true;
    }
    activeGameSessionEpochs.delete(username);
    activeGameSessionSources.delete(username);
    const pending = getPendingGameSessionSwitch(username);
    if (!pending || !incomingEpoch || pending.sessionEpoch <= incomingEpoch) {
        pendingGameSessionSwitches.delete(username);
    }
    saveActiveGames();
    return true;
}

function clearActiveGameMembers(gameName: string, game: GameData): void {
    for (const pname of Object.keys(game.players || {})) {
        if (activeGames.get(pname) === gameName) {
            activeGames.delete(pname);
            activeGameSessionEpochs.delete(pname);
            activeGameSessionSources.delete(pname);
            pendingGameSessionSwitches.delete(pname);
        }
    }
    if (activeGames.get(game.gm) === gameName) {
        activeGames.delete(game.gm);
        activeGameSessionEpochs.delete(game.gm);
        activeGameSessionSources.delete(game.gm);
        pendingGameSessionSwitches.delete(game.gm);
    }
    saveActiveGames();
}

/** Get the game a user is GM of and has entered, or null */
function getActiveGmGame(username: string): { name: string; game: GameData } | null {
    const gameName = activeGames.get(username);
    if (!gameName) return null;
    const game = games.get(gameName);
    if (!game || game.gm !== username) return null;
    return { name: gameName, game };
}

function getActiveGameContext(username: string): { name: string; gm: string; isGM: boolean } | null {
    const login = String(username || '').trim();
    const gameName = activeGames.get(login);
    if (!login || !gameName) return null;
    const game = games.get(gameName);
    if (!isAcceptedGameMember(game, login)) return null;
    return {
        name: gameName,
        gm: String(game!.gm || '').trim(),
        isGM: game!.gm === login,
    };
}

export function activeSheetMembers(login: string): string[] {
    const active = getActiveGameContext(login);
    return active?.isGM ? getGameMemberLogins(games.get(active.name)).filter(id =>
        id !== login && !users.get(id)?.isSL && !/^(all|sl|keeper|gm)$/i.test(id)) : [];
}

function isActiveGameGm(username?: string): boolean {
    if (!username) return false;
    return !!getActiveGmGame(username);
}

// ---- Group system (file permissions) ----
interface GroupData2 {
    name: string;
    members: string[];
    owner: string;
}
const groups = new Map<string, GroupData2>();
let groupsJsonPath = "./data/groups.json";

function setGroupsFilePath(dataRoot: string): void {
    groupsJsonPath = path.join(dataRoot, "groups.json");
}

function loadGroups(): void {
    try {
        if (fs.existsSync(groupsJsonPath)) {
            const data = fs.readFileSync(groupsJsonPath, "utf-8");
            const parsed = JSON.parse(data);
            groups.clear();
            for (const [name, group] of Object.entries(parsed)) {
                groups.set(name, group as GroupData2);
            }
            console.log("[groups] Groups loaded");
        }
    } catch (err) {
        console.error("[groups] Load failed");
    }
}

function saveGroups(): void {
    try {
        const dir = path.dirname(groupsJsonPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const obj: Record<string, GroupData2> = {};
        for (const [name, group] of groups) obj[name] = group;
        fs.writeFileSync(groupsJsonPath, JSON.stringify(obj, null, 2), "utf-8");
    } catch (err) {
        console.error("[groups] Save failed");
    }
}

/** Ensure the default "users" group exists and every user without groups has it. */
function ensureDefaultGroup(): void {
    if (!groups.has("users")) {
        groups.set("users", { name: "users", members: [], owner: "SL" });
    }
    const usersGroup = groups.get("users")!;
    for (const user of users.values()) {
        if (!Array.isArray(user.groups) || user.groups.length === 0) {
            user.groups = ["users"];
            if (!usersGroup.members.includes(user.username)) {
                usersGroup.members.push(user.username);
            }
        }
    }
}

function getUserGroups(username: string): string[] {
    const user = users.get(username);
    if (user && Array.isArray(user.groups) && user.groups.length > 0) {
        return user.groups;
    }
    return ["users"];
}

function getPrimaryGroup(username: string): string {
    const g = getUserGroups(username);
    return g[0] || "users";
}

function hasKeeperSessionAccess(req): boolean {
    // Account GM (SL / explicit GM account)
    if (req.session?.isGM) return true;
    // Game GM (must currently have entered their game)
    return isActiveGameGm(req.session?.username);
}

/** Translate a login username to display name for session/WS routing.
 *  Game data (activeGames, game.players, game.broadcast) uses login usernames,
 *  but sessions and WS subscriptions are keyed by display names. */
function toDisplayName(loginUsername: string): string {
    const user = users.get(loginUsername);
    return user?.displayName || loginUsername;
}

async function pathExistsAsync(targetPath: string): Promise<boolean> {
    try {
        await fs.promises.lstat(targetPath);
        return true;
    } catch (error: any) {
        return String(error?.code || "").toUpperCase() !== "ENOENT";
    }
}

function runChildProcessBestEffort(command: string, args: string[], timeoutMs = 2000): Promise<void> {
    return new Promise((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve();
        };
        try {
            const child = childProcess.spawn(command, args, {
                windowsHide: true,
                stdio: "ignore"
            });
            timer = setTimeout(() => {
                try { child.kill(); } catch {}
                finish();
            }, Math.max(250, timeoutMs));
            if (typeof timer.unref === "function") timer.unref();
            child.once("exit", finish);
            child.once("error", finish);
        } catch {
            finish();
        }
    });
}

async function tryForceDeleteWindowsFile(targetPath: string): Promise<boolean> {
    if (!(await pathExistsAsync(targetPath))) return true;
    if (process.platform !== "win32") return false;
    await runChildProcessBestEffort("attrib", ["-R", "-H", "-S", targetPath]);
    try {
        await fs.promises.chmod(targetPath, 0o666);
    } catch {
        // ignore
    }
    try {
        await fs.promises.unlink(targetPath);
        return true;
    } catch {
        // fall through to cmd.exe for Windows-specific locked/read-only edge cases
    }
    const comspec = process.env.ComSpec || "cmd.exe";
    const escaped = String(targetPath || "").replace(/"/g, '""');
    await runChildProcessBestEffort(comspec, ["/d", "/s", "/c", `del /f /q "${escaped}"`]);
    return !(await pathExistsAsync(targetPath));
}

const deferredDeletePaths = new Set<string>();

async function tryDeleteFileNow(targetPath: string): Promise<boolean> {
    if (!(await pathExistsAsync(targetPath))) return true;
    try {
        await fs.promises.chmod(targetPath, 0o666);
    } catch {
        // ignore
    }
    try {
        await fs.promises.unlink(targetPath);
        return true;
    } catch {
        // fall through to Windows-specific force delete
    }
    if (await tryForceDeleteWindowsFile(targetPath)) return true;
    return !(await pathExistsAsync(targetPath));
}

async function tryRemoveEmptyDirectory(dirPath: string): Promise<void> {
    try {
        if ((await fs.promises.readdir(dirPath)).length === 0) {
            await fs.promises.rmdir(dirPath);
        }
    } catch {
        // ignore
    }
}

function scheduleDeferredDelete(targetPath: string): void {
    const normalized = path.resolve(targetPath);
    if (deferredDeletePaths.has(normalized)) return;
    deferredDeletePaths.add(normalized);
    const delays = process.platform === "win32"
        ? [2000, 10000, 30000, 120000, 300000]
        : [1000, 5000, 30000];
    let index = 0;
    const run = async () => {
        try {
            if (!(await pathExistsAsync(normalized)) || await tryDeleteFileNow(normalized)) {
                deferredDeletePaths.delete(normalized);
                await tryRemoveEmptyDirectory(path.dirname(normalized));
                return;
            }
        } catch {
            // retry below
        }
        if (index >= delays.length) {
            deferredDeletePaths.delete(normalized);
            return;
        }
        const timer = setTimeout(() => { void run(); }, delays[index++]);
        if (typeof timer.unref === "function") timer.unref();
    };
    const timer = setTimeout(() => { void run(); }, delays[index++]);
    if (typeof timer.unref === "function") timer.unref();
}

function isPathWithin(parentPath: string, childPath: string): boolean {
    const parent = path.resolve(parentPath);
    const child = path.resolve(childPath);
    const parentCmp = process.platform === "win32" ? parent.toLowerCase() : parent;
    const childCmp = process.platform === "win32" ? child.toLowerCase() : child;
    if (childCmp === parentCmp) return true;
    const rel = path.relative(parentCmp, childCmp);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function getDeletePendingDir(targetPath: string, userHome?: string): string {
    const baseDir = userHome && isPathWithin(userHome, targetPath)
        ? path.resolve(userHome)
        : path.dirname(path.resolve(targetPath));
    return path.join(baseDir, ".delete-pending");
}

function hideWindowsPathBestEffort(targetPath: string): void {
    if (process.platform !== "win32") return;
    void runChildProcessBestEffort("attrib", ["+H", targetPath]);
}

function cleanupDeletePendingDirBestEffort(userHome?: string): void {
    if (!userHome) return;
    const cleanupKey = path.resolve(userHome).toLowerCase();
    const now = Date.now();
    const lastRun = cleanupDeletePendingLastRun.get(cleanupKey) || 0;
    if (cleanupDeletePendingRunning.has(cleanupKey) || now - lastRun < 60000) return;
    cleanupDeletePendingLastRun.set(cleanupKey, now);
    cleanupDeletePendingRunning.add(cleanupKey);
    const cleanupScript = `
const fs = require("fs");
const path = require("path");
const userHome = process.argv[1];
if (!userHome) process.exit(0);
const pendingDir = path.join(path.resolve(userHome), ".delete-pending");
function makeWritable(targetPath) {
  try { fs.chmodSync(targetPath, 0o666); } catch {}
}
try {
  if (!fs.existsSync(pendingDir)) process.exit(0);
  const entries = fs.readdirSync(pendingDir).slice(0, 50);
  for (const entry of entries) {
    const full = path.join(pendingDir, entry);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      makeWritable(full);
      try { fs.unlinkSync(full); } catch {}
    } catch {}
  }
  try {
    if (fs.existsSync(pendingDir) && fs.readdirSync(pendingDir).length === 0) fs.rmdirSync(pendingDir);
  } catch {}
} catch {}
`;
    try {
        const child = childProcess.spawn(process.execPath, ["-e", cleanupScript, userHome], {
            detached: false,
            windowsHide: true,
            stdio: "ignore"
        });
        const clearRunning = () => cleanupDeletePendingRunning.delete(cleanupKey);
        const timer = setTimeout(() => {
            try { child.kill(); } catch {}
            clearRunning();
        }, 3000);
        if (typeof timer.unref === "function") timer.unref();
        child.on("exit", () => { clearTimeout(timer); clearRunning(); });
        child.on("error", () => { clearTimeout(timer); clearRunning(); });
        if (typeof child.unref === "function") child.unref();
    } catch {
        cleanupDeletePendingRunning.delete(cleanupKey);
        // Delete-pending cleanup is opportunistic and must never block file operations.
    }
}

async function tryMoveFileToDeletePending(targetPath: string, userHome?: string): Promise<boolean> {
    if (!(await pathExistsAsync(targetPath))) return true;
    const pendingDir = getDeletePendingDir(targetPath, userHome);
    try {
        await fs.promises.mkdir(pendingDir, { recursive: true });
        hideWindowsPathBestEffort(pendingDir);
    } catch {
        return false;
    }
    const safeBase = (path.basename(targetPath) || "file")
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
        .slice(0, 96) || "file";
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const pendingPath = path.join(pendingDir, `${Date.now()}-${process.pid}-${attempt}-${safeBase}`);
        try {
            await fs.promises.rename(targetPath, pendingPath);
            scheduleDeferredDelete(pendingPath);
            return true;
        } catch {
            if (!(await pathExistsAsync(targetPath))) return true;
        }
    }
    return false;
}

function isTransientWindowsDeleteError(error: any): boolean {
    if (process.platform !== "win32" || !error) return false;
    const code = String(error.code || "").trim().toUpperCase();
    return code === "EPERM" || code === "EBUSY" || code === "UNKNOWN";
}

function isVersionedTtrpgSnapshotPath(targetPath: string): boolean {
    const normalized = String(targetPath || "").replace(/\//g, "\\");
    return /\\public_html\\ttrpg-map\\(?:draft-v1|live-v3)\\[^\\]+\\snapshots\\(?:draft|live)-r\d+-t\d+\.json$/i.test(normalized);
}

function waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

async function unlinkFileWithRetry(targetPath: string): Promise<{ deleted: boolean; lastError: any; }> {
    const delays = process.platform === "win32" ? [0, 40, 120, 250] : [0];
    let lastError: any = null;
    for (let index = 0; index < delays.length; index += 1) {
        const delayMs = delays[index];
        if (delayMs > 0) {
            await waitMs(delayMs);
        }
        if (!(await pathExistsAsync(targetPath))) {
            return { deleted: true, lastError: null };
        }
        try {
            await fs.promises.chmod(targetPath, 0o666);
        } catch {
            // ignore
        }
        try {
            await fs.promises.unlink(targetPath);
            return { deleted: true, lastError: null };
        } catch (error: any) {
            lastError = error;
            if (!(await pathExistsAsync(targetPath))) {
                return { deleted: true, lastError: null };
            }
            if (!isTransientWindowsDeleteError(error)) {
                break;
            }
        }
    }
    return {
        deleted: !(await pathExistsAsync(targetPath)),
        lastError
    };
}

async function flushEntryPermissionsBestEffort(dirPath: string): Promise<void> {
    const pending = permissionCleanupPending.get(dirPath);
    if (!pending || pending.size === 0) return;
    permissionCleanupPending.delete(dirPath);
    permissionCleanupTimers.delete(dirPath);
    const entryNames = Array.from(pending);
    const filePath = path.join(dirPath, permSvc.PERMISSIONS_FILENAME);
    try {
        let raw = "";
        try {
            raw = await fs.promises.readFile(filePath, "utf8");
        } catch (error: any) {
            if (String(error?.code || "").toUpperCase() === "ENOENT") return;
            throw error;
        }
        let data: any = null;
        try {
            data = JSON.parse(raw);
        } catch {
            return;
        }
        if (!data || !data.files) return;
        let changed = false;
        for (const entryName of entryNames) {
            if (entryName in data.files) {
                delete data.files[entryName];
                changed = true;
            }
        }
        if (!changed) return;
        const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
        await fs.promises.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
        await fs.promises.rename(tmpPath, filePath);
    } catch (error) {
        // Permission metadata cleanup is opportunistic. Requeue once so a transient
        // Windows/share lock does not spawn one process per deleted file.
        const existing = permissionCleanupPending.get(dirPath) || new Set<string>();
        for (const entryName of entryNames) existing.add(entryName);
        permissionCleanupPending.set(dirPath, existing);
        if (!permissionCleanupTimers.has(dirPath)) {
            const timer = setTimeout(() => { void flushEntryPermissionsBestEffort(dirPath); }, 10000);
            if (typeof timer.unref === "function") timer.unref();
            permissionCleanupTimers.set(dirPath, timer);
        }
    }
}

function removeEntryPermissionsBestEffort(dirPath: string, entryName: string, _label: string): void {
    if (!dirPath || !entryName) return;
    const pending = permissionCleanupPending.get(dirPath) || new Set<string>();
    pending.add(entryName);
    permissionCleanupPending.set(dirPath, pending);
    if (permissionCleanupTimers.has(dirPath)) return;
    const timer = setTimeout(() => { void flushEntryPermissionsBestEffort(dirPath); }, 1000);
    if (typeof timer.unref === "function") timer.unref();
    permissionCleanupTimers.set(dirPath, timer);
}

function sendFileDeleteOk(res: any, dirPath: string, entryName: string, homeOwner: string): any {
    try {
        webdavService_1.invalidateUsageCache(homeOwner);
    } catch {
        // Cache invalidation should not hold the delete response.
    }
    removeEntryPermissionsBestEffort(dirPath, entryName, path.join(dirPath, entryName));
    return res.type("text/plain").send("OK");
}

function parseBooleanFlag(value): boolean {
    if (value === true || value === 1)
        return true;
    const normalized = String(value || "").trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
}

function getCookieValue(req, name: string): string {
    const raw = String(req.headers?.cookie || "").trim();
    if (!raw)
        return "";
    const pairs = raw.split(";");
    for (const pair of pairs) {
        const index = pair.indexOf("=");
        if (index <= 0)
            continue;
        const key = pair.slice(0, index).trim();
        if (key !== name)
            continue;
        return decodeURIComponent(pair.slice(index + 1).trim());
    }
    return "";
}

function shouldUseSecureRefreshCookie(req): boolean {
    if (req.secure)
        return true;
    return false;
}

function clearRefreshCookie(req, res): void {
    res.clearCookie(refreshName(req), {
        httpOnly: true,
        sameSite: "strict",
        secure: shouldUseSecureRefreshCookie(req),
        path: "/",
    });
}

function setRefreshCookie(req, res, token: string, maxAgeMs: number): void {
    res.cookie(refreshName(req), token, {
        httpOnly: true,
        sameSite: "strict",
        secure: shouldUseSecureRefreshCookie(req),
        path: "/",
        maxAge: Math.max(0, Math.round(maxAgeMs)),
    });
}

function deriveRememberedDeviceLabel(req, requestedLabel): string {
    const cleanLabel = String(requestedLabel || "").trim();
    if (cleanLabel)
        return cleanLabel.slice(0, 80);
    const detected = detectClient(req.get("user-agent") ?? undefined);
    const browser = String(detected.browser || "").trim();
    const version = String(detected.version || "").trim();
    const fallback = browser ? `${browser}${version ? ` ${version}` : ""}` : "This device";
    return fallback.slice(0, 80);
}

function applyAuthenticatedSession(req, user): void {
    if (enforceSafeDisplayNameForUser(user)) {
        saveUsers();
    }
    if (user.sessionMaxAge && req.session.cookie) {
        req.session.cookie.maxAge = user.sessionMaxAge;
    }
    if (user.isSL || user.isGM) {
        req.session.isGM = true;
        req.session.isPlayer = false;
    }
    else {
        req.session.isPlayer = true;
        req.session.isGM = false;
    }
    req.session.username = user.username;
    req.session.displayName = user.displayName;
}

function buildSessionStateResponse(req): string {
    const role = hasKeeperSessionAccess(req) ? "GM" : "PLAYER";
    const accountGM = req.session?.isGM ? "1" : "0";
    const displayName = req.session?.displayName || "unknown";
    const loginUsername = req.session?.username || "";
    return `OK|${displayName}|${role}|${accountGM}|${loginUsername}`;
}

function recordJourney(service, event): void {
    if (!service || !event?.journeyId) return;
    void service.record(event).catch((error) => {
        console.warn("[journey] Failed to record event:", error instanceof Error ? error.message : String(error));
    });
}

function saveSessionAndRespond(req, res, onSuccess: () => void | Promise<void>, onFailure?: (error: Error) => void): void {
    const complete = () => {
        Promise.resolve(onSuccess()).catch((error) => {
            console.error("[auth] Post-session work failed");
            if (!res.headersSent) res.status(500).type("text/plain").send("Authentication persistence failed");
        });
    };
    if (!req.session || typeof req.session.save !== "function") {
        complete();
        return;
    }
    req.session.save((err) => {
        if (err) {
            console.error("[auth] Session save failed");
            onFailure?.(err instanceof Error ? err : new Error(String(err)));
            return res.status(500).type("text/plain").send("Session save failed");
        }
        complete();
    });
}

/**
 * Build a map of loginUsername → session key (naam) from connected sessions.
 * Every connected, logged-in player has a session with session.username = loginName
 * and session.id = their display name (naam). This is the authoritative mapping.
 */
function buildLoginToNaamMap(sessionStore: any): Map<string, string> {
    const map = new Map<string, string>();
    for (const session of sessionStore.enumerate()) {
        if (session.username) {
            map.set(session.username, session.id);
        }
    }
    return map;
}

function getLiveDisplayName(loginUsername: string, sessionStore: any, loginToNaam?: Map<string, string>): string {
    const map = loginToNaam ?? buildLoginToNaamMap(sessionStore);
    const mapped = map.get(loginUsername);
    if (mapped) return mapped;
    const resolved = resolveSessionIdentity(sessionStore, loginUsername);
    return resolved || toDisplayName(loginUsername);
}

function getDisplayNameCandidates(loginUsername: string, sessionStore: any, loginToNaam?: Map<string, string>): string[] {
    const map = loginToNaam ?? buildLoginToNaamMap(sessionStore);
    const candidates: string[] = [];
    const addCandidate = (value: string | undefined | null) => {
        const text = String(value || "").trim();
        if (!text) return;
        if (!candidates.some((existing) => existing.toLowerCase() === text.toLowerCase())) {
            candidates.push(text);
        }
    };
    addCandidate(map.get(loginUsername));
    addCandidate(toDisplayName(loginUsername));
    addCandidate(loginUsername);
    for (const alias of getIdentityAliasesFor(sessionStore, loginUsername)) {
        addCandidate(alias);
    }
    return candidates;
}

function getGameMemberLogins(game: any): string[] {
    if (!game) return [];
    const members = new Set<string>();
    for (const player of Object.keys(game.players || {})) {
        if (game.players[player] === "accepted") {
            members.add(player);
        }
    }
    if (game.gm) {
        members.add(game.gm);
    }
    return Array.from(members);
}

function getSenderGamesForBroadcast(loginId: string): string[] {
    const activeGame = activeGames.get(loginId);
    if (activeGame) {
        const game = games.get(activeGame);
        if (game && (game.gm === loginId || game.players[loginId] === "accepted")) {
            return [activeGame];
        }
    }

    const matchingGames: string[] = [];
    for (const [name, game] of games) {
        if (game.gm === loginId || game.players[loginId] === "accepted") {
            matchingGames.push(name);
        }
    }
    return matchingGames.length === 1 ? matchingGames : [];
}

function resolveLoginForSessionId(sessionStore: any, sessionId: string): string {
    const wanted = identityKey(resolveSessionIdentity(sessionStore, sessionId));
    if (!wanted) return "";

    for (const session of sessionStore.enumerate()) {
        if (identityKey(session.id) === wanted || identityKey(session.username) === wanted) {
            return String(session.username || "").trim();
        }
    }

    for (const user of users.values()) {
        if (identityKey(user.username) === wanted) return user.username;
        if (identityKey(user.displayName) === wanted) return user.username;
    }

    return "";
}

function hasCanonicalGameBroadcast(loginId: string): boolean {
    for (const gameName of getSenderGamesForBroadcast(loginId)) {
        const game = games.get(gameName);
        if (game && Object.keys(game.broadcast || {}).length > 0) {
            return true;
        }
    }
    return false;
}

function clearBroadcastForLogin(loginUsername: string, sessionStore: any, loginToNaam?: Map<string, string>): void {
    const map = loginToNaam ?? buildLoginToNaamMap(sessionStore);
    const ids = new Set<string>(getDisplayNameCandidates(loginUsername, sessionStore, map));
    for (const session of sessionStore.enumerate()) {
        if (identityKey(session.username) === identityKey(loginUsername)) {
            ids.add(session.id);
        }
    }
    ids.forEach((id) => {
        if (!id || !hasSessionIdentity(sessionStore, id)) return;
        sessionStore.updateBroadcast(resolveSessionIdentity(sessionStore, id), (config: any) => {
            config.toAll = false;
            config.targets.clear();
        });
    });
}

/**
 * Keep legacy per-session broadcast routes clear for game members.
 * Roll delivery resolves game.broadcast at send time, so "all" stays dynamic.
 * Called after GAMEBROADCAST and GAMEENTER.
 */
function syncGameBroadcastToSessionStore(game: any, sessionStore: any): void {
    {
        const loginToNaam = buildLoginToNaamMap(sessionStore);
        const allMembers = getGameMemberLogins(game);
        for (const member of allMembers) {
            clearBroadcastForLogin(member, sessionStore, loginToNaam);
        }
        console.log("[gameBroadcast] Canonical routes active");
        return;
    }

}

/** Broadcast a dice roll result to game members (Option B — separate from SL broadcast) */
function gameBroadcastPayload(sessionStore: any, loginId: string, senderNaam: string, payload: string): void {
    // Cached per-session routes are legacy state. Canonical game.broadcast decides delivery here.
    const senderConfig = sessionStore.getBroadcastConfig(senderNaam);
    if (senderConfig && (senderConfig.toAll || senderConfig.targets.size > 0)) {
        console.log("[gameBroadcast] Using canonical broadcast state");
    }
    const senderGames = getSenderGamesForBroadcast(loginId);

    if (senderGames.length === 0) {
        console.log("[gameBroadcast] No unambiguous active game");
        return;
    }

    const deliveredLogins = new Set<string>();
    const deliverToLogin = (login: string): void => {
        const loginKey = identityKey(login);
        if (!loginKey || deliveredLogins.has(loginKey)) return;
        deliveredLogins.add(loginKey);
        if (typeof sessionStore.sendToLogin === "function") {
            sessionStore.sendToLogin(login, payload, { sourceLogin: loginId });
        } else {
            sessionStore.sendTo(login, payload);
        }
    };
    deliveredLogins.add(identityKey(loginId));
    deliveredLogins.add("sl");

    for (const gameName of senderGames) {
        const game = games.get(gameName);
        if (!game) continue;


        // GM of this game always receives player rolls
        if (game.gm !== loginId) {
            deliverToLogin(game.gm);
        }

        // Helper: resolve a target keyword ("all"/"gm"/username) and deliver
        const deliverToTarget = (target: string): void => {
            if (target === "all") {
                // Expand "all" to every accepted player + the GM
                const allMembers = getGameMemberLogins(game);
                for (const member of allMembers) {
                    deliverToLogin(member);
                }
                return;
            }
            const actualTarget = target === "gm" ? game.gm : target;
            const memberSet = new Set(getGameMemberLogins(game));
            if (!memberSet.has(actualTarget)) {
                console.warn("[gameBroadcast] Skipped non-member target");
                return;
            }
            deliverToLogin(actualTarget);
        };

        // Per-sender routes
        const targets = game.broadcast[loginId];
        if (targets) for (const target of targets) deliverToTarget(target);
        // "all" from-key — applies to every sender in this game
        const allTargets = game.broadcast["all"];
        if (allTargets) for (const target of allTargets) deliverToTarget(target);
        // "gm" from-key — applies when sender is this game's GM
        if (loginId === game.gm) {
            const gmTargets = game.broadcast["gm"];
            if (gmTargets) for (const target of gmTargets) deliverToTarget(target);
        }
    }
}

function setUsersFilePath(dataRoot: string): void {
    usersFilePath = path.join(dataRoot, "users.json");
}

function normalizeUserRecord(user: any): any | null {
    if (!user || !user.username) {
        return null;
    }
    const normalized = { ...user };
    normalized.isSL = user.isSL === true;
    // Backward compatibility: SL is always GM/admin.
    normalized.isGM = user.isSL === true || user.isGM === true;
    if (typeof normalized.displayName !== "string" || normalized.displayName.trim().length === 0) {
        normalized.displayName = normalized.username;
    }
    // Backward compatibility: add groups field if missing
    if (!Array.isArray(normalized.groups)) {
        normalized.groups = [];
    }
    return normalized;
}

function queueRollResultForSender(sessionStore: any, loginId: string, senderNaam: string, payload: string): void {
    const stableLogin = String(loginId || "").trim();
    if (stableLogin && typeof sessionStore.sendToLogin === "function") {
        sessionStore.sendToLogin(stableLogin, payload, { sourceLogin: stableLogin });
        return;
    }
    sessionStore.enqueue(senderNaam, payload);
}

function queueRollResultForKeeper(sessionStore: any, loginId: string, payload: string): void {
    sessionStore.sendTo("SL", payload, { sourceLogin: String(loginId || "").trim() });
}

function displayNameConflictsWithAnotherUsername(displayName: string | undefined | null, username: string | undefined | null): boolean {
    const wanted = identityKey(displayName);
    const currentUsername = identityKey(username);
    if (!wanted) return true;
    if (isReservedIdentityName(wanted)) return true;
    for (const user of users.values()) {
        const otherUsername = identityKey(user?.username);
        if (!otherUsername || otherUsername === currentUsername) continue;
        if (otherUsername === wanted) return true;
    }
    return false;
}

function enforceSafeDisplayNameForUser(user: any): boolean {
    if (!user || !user.username) return false;
    const currentDisplayName = String(user.displayName || "").trim();
    if (!displayNameConflictsWithAnotherUsername(currentDisplayName, user.username)) return false;
    user.displayName = user.username;
    return currentDisplayName !== user.displayName;
}

function repairUnsafeDisplayNames(): void {
    let changed = false;
    for (const user of users.values()) {
        if (enforceSafeDisplayNameForUser(user)) {
            changed = true;
        }
    }
    if (changed) {
        console.warn("[auth] Repaired unsafe display names that conflicted with usernames");
        saveUsers();
    }
}

function loadUsers(): void {
    try {
        if (fs.existsSync(usersFilePath)) {
            const data = fs.readFileSync(usersFilePath, "utf-8");
            const parsed = JSON.parse(data);
            if (Array.isArray(parsed)) {
                users.clear();
                for (const user of parsed) {
                    const normalizedUser = normalizeUserRecord(user);
                    if (normalizedUser) {
                        users.set(normalizedUser.username, normalizedUser);
                    }
                }
                repairUnsafeDisplayNames();
                usersFileLoadOutcome = users.size > 0 ? "ok-nonempty" : "ok-empty";
                if (usersFileLoadOutcome === "ok-nonempty") {
                    // Confirmed real data on disk → remember that this store is established.
                    markStoreEstablished();
                }
                console.log("[auth] Accounts loaded");
            } else {
                usersFileLoadOutcome = "error";
                console.error(`[auth] users.json exists but is not an array; treating as load error`);
            }
        } else {
            usersFileLoadOutcome = "missing";
        }
    } catch (err) {
        usersFileLoadOutcome = "error";
        console.error("[auth] Account load failed");
    }
}

function saveUsers(): void {
    try {
        const userArray = Array.from(users.values());
        // Safeguard 1: an empty user set is never legitimate (SL is always ensured,
        // and USERDEL refuses to remove SL). Refuse rather than destroy all accounts.
        if (userArray.length === 0) {
            console.error("[auth] REFUSING to save 0 users — this would wipe all accounts. Keeping existing file.");
            return;
        }
        // Safeguard 3: never persist while in safe mode (store loaded empty/corrupt
        // despite having been established). Avoids overwriting recoverable data.
        if (storeSafeMode) {
            console.error("[auth] REFUSING to save users in safe mode. Restore users.json or delete the marker to resume writes.");
            return;
        }
        // Ensure directory exists
        const dir = path.dirname(usersFilePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        // Safeguard 2: back up before overwriting a larger set on disk.
        backupBeforeShrink(usersFilePath, userArray.length);
        fs.writeFileSync(usersFilePath, JSON.stringify(userArray, null, 2), "utf-8");
        markStoreEstablished();
        console.log("[auth] Accounts saved");
    } catch (err) {
        console.error("[auth] Account save failed");
    }
}
function createTerningRouter(sessionStore, rngService, cardService, fortuneStore, broadcastStore, tokenSnapshotStore, options = DEFAULT_OPTIONS) {
    const router = (0, express_1.Router)();
    const vttFeaturesEnabled = options.vttFeaturesEnabled !== false;
    router.use((req, res, next) => {
        const kom = String(req.query?.kom || "").trim().toUpperCase();
        if (!isQueuedPublicFileKom(kom)) {
            next();
            return;
        }
        return publicFileOperationQueue_1.publicFileOperationGate(`terning:${kom}`)(req, res, next);
    });
    const tokenService = options.tokenService;
    const tokenLibrary = options.tokenLibrary;
    const rollLogService = vttFeaturesEnabled
        ? options.rollLogService
            || (options.usersRoot ? new rollLogService_1.RollLogService(options.usersRoot) : null)
        : null;
    const verifiableEntropyCoordinator = options.verifiableEntropyCoordinator;
    const shakeEntropyService = options.shakeEntropyService;
    if (options.journeyAuditService) gameSessionJourneyAuditService = options.journeyAuditService;

    // Rate limiting middleware to prevent DOS attacks
    router.use((req, res, next) => {
        if (isInternalHttp(req)) {
            return next();
        }
        const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
        const result = checkRateLimit(clientIp);
        if (!result.allowed) {
            console.log("[rate-limit] Request blocked");
            res.set("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
            return res.status(429).type("text/plain").send("For mange forespørsler. Vent litt og prøv igjen.");
        }
        next();
    });

    // Set up users file path and load existing users
    if (options.dataRoot) {
        setUsersFilePath(options.dataRoot);
        if (vttFeaturesEnabled) {
            setGamesFilePath(options.dataRoot);
            setGroupsFilePath(options.dataRoot);
        }
    }
    loadUsers();
    if (vttFeaturesEnabled) {
        loadGames();
        loadGroups();
        ensureDefaultGroup();
        saveGroups();
    }

    // Set up roll logging if usersRoot is configured
    if (rollLogService) {
        console.log(`[roll-log] Roll logging service initialized`);
        sessionStore.setRollLogger((id, payload, message) => {
            // Parse legacy roll format: systemCode#dateTimestamp - expression=result # stats # playerName
            // Timestamp format: DD/MM/YYYY HH:MM:SS,mmm or similar date formats
            // Example: 3#10/02/2026 04:50:14,331 -  "Medicine"5=-2+5 = 3 # 100:2|1t100:2 # NewChar
            const match = payload.match(/^(\d+)#([^-]+?)\s+-\s+(.+?)\s*=\s*(.+?)\s+#\s+(.+)$/);
            if (match) {
                const [, systemCode, timestamp, expression, result, rest] = match;
                // rest might be "stats # playerName" or just "playerName"
                // Extract playerName (last part after final #)
                const lastHashIndex = rest.lastIndexOf('#');
                const playerName = lastHashIndex >= 0 ? rest.substring(lastHashIndex + 1).trim() : rest.trim();

                const username = sessionStore.getOrCreate(id).username || id;
                logRollToFile(
                    rollLogService,
                    username,
                    playerName,
                    systemCode,
                    expression,
                    result,
                    payload,
                    message?.messageId,
                );
            }
        });

        // Load recent roll history from master log on startup
        // Maximum 250 entries per user, 10 second timeout
        rollLogService.loadRecentHistory(sessionStore, 250, 10);
    }

    // Embedded apps without an administrator password must not bootstrap an SL account.
    if (!users.has("SL")) {
        // Safeguard 3: if this store was previously established but users.json came up
        // Never replace a missing or unreadable account store with a new SL account.
        const storeWasEstablished = fs.existsSync(storeEstablishedMarkerPath());
        const loadLooksLikeLoss = usersFileLoadOutcome !== "ok-nonempty";
        if (storeWasEstablished && loadLooksLikeLoss) {
            storeSafeMode = true;
            console.error("========================================================================");
            console.error("[auth] SAFE MODE — refusing to auto-initialize.");
            console.error(`[auth] users.json came up '${usersFileLoadOutcome}' but this store was`);
            console.error("[auth] previously established (marker present). Writing a fresh SL over");
            console.error("[auth] it would cement data loss, so persistence is now read-only.");
            console.error("[auth] Restore users.json from backup, then restart. To force a genuine");
            console.error("[auth] fresh install, remove the store marker only after backing up the account store.");
            console.error("========================================================================");
        } else if (options.gmPassword?.trim()) {
            const slPassword = options.gmPassword;
            const passwordHash = bcrypt.hashSync(slPassword, 10);
            users.set("SL", {
                username: "SL",
                passwordHash: passwordHash,
                displayName: "SL",
                isSL: true,
                isGM: true
            });
            console.log("[auth] SL account initialized with configured password");
            saveUsers(); // Save the new SL account
        }
    }

    // Auto-enable quality gate if audio entropy is running (auto-started by server)
    // Uses delayed check because auto-start is async and may not have completed yet
    const audioEntropy = options.audioEntropyService;
    const isTsimPrimaryCryptoFallbackAllowed = () => {
        try {
            return verifiableEntropyCoordinator?.getStatus?.().policy?.allowCryptoOnlyFallback === true;
        } catch (_error) {
            return false;
        }
    };
    const formatEntropyQualityGateAlert = (alertTime: string, paused: boolean, reason: string, html = false) => {
        if (paused && isTsimPrimaryCryptoFallbackAllowed()) {
            const text = `${alertTime} - AUDIO QUALITY LOW: ${reason} (TSim crypto fallback active; dice continue degraded)`;
            return html ? `<font color="orange"><b>${text}</b></font>` : text;
        }
        if (paused) {
            const text = `${alertTime} - ENTROPY PAUSED: ${reason}`;
            return html ? `<font color="red"><b>${text}</b></font>` : text;
        }
        const text = `${alertTime} - ENTROPY RESUMED: ${reason}`;
        return html ? `<font color="green"><b>${text}</b></font>` : text;
    };
    const enableQualityGateIfRunning = () => {
        if (!audioEntropy || !audioEntropy.getStatus().running) return false;
        if (!audioEntropy.isQualityGateEnabled()) {
            console.log("[router] Audio entropy running - enabling quality gate...");
            audioEntropy.enableQualityGate((paused: boolean, reason: string) => {
                const alertTime = formatLegacyTimestamp(new Date());
                sessionStore.enqueue("SL", formatEntropyQualityGateAlert(alertTime, paused, reason));
            });
            console.log("[router] Quality gate enabled for audio entropy");
        }
        return true;
    };

    // Check immediately, then retry after delay if auto-start is still in progress
    if (!enableQualityGateIfRunning() && audioEntropy) {
        setTimeout(() => {
            if (!enableQualityGateIfRunning()) {
                console.log("[router] Audio entropy not running after startup delay");
            }
        }, 3000); // Check again after 3 seconds
    }

    const ensureGlobalBroadcastFor = (id) => {
        if (!broadcastStore.isEnabled())
            return;
        sessionStore.updateBroadcast(id, (config) => {
            config.toAll = true;
        });
    };
    const parseTokenLines = (input) => {
        if (Array.isArray(input)) {
            return input.map((value) => (typeof value === "string" ? value.trim() : "")).filter((line) => line.length > 0);
        }
        if (typeof input === "string") {
            return input
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line.length > 0);
        }
        return [];
    };
    if (vttFeaturesEnabled) router.post("/api/handout-names", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const login = req.session?.username;
        const active = login && getActiveGameContext(login);
        if (!active || req.get("X-TSim-Request") !== "1") return res.sendStatus(403);
        const game = games.get(active.name)!;
        try {
            const result = await require("../services/handoutNames").handoutNames(options.dataRoot || "./data", {
                login, gm: active.gm, game: active.name, created: game.created,
                accepts: (who: string) => activeGames.get(login) === active.name &&
                    games.get(active.name) === game && isAcceptedGameMember(game, who)
            }, req.body || {});
            if (result.changed.size) sessionStore.emit("handoutNamesChanged", active.name, result.changed);
            return res.json({ rows: result.rows });
        } catch (error) {
            if ([400, 403, 409].includes(error.status)) return res.status(error.status).json({ error: error.message });
            return res.status(500).json({ error: "Handout name storage unavailable" });
        }
    });
    router.get("/api/tokens", (req, res) => {
        // Require login for API access
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).json({ error: "Login required" });
        }
        if (!tokenLibrary) {
            return res.status(501).json({ error: "Token library unavailable" });
        }
        const navn = String(req.query.navn ?? "").trim();
        if (!navn) {
            return res.status(400).json({ error: "Missing navn" });
        }
        const systemParam = String(req.query.system ?? "generelt");
        const systemCode = mapSystemCode(systemParam || "generelt");
        const state = tokenLibrary.getState(navn, systemCode);
        return res.json({
            tokens: state.tokens,
            tokensText: state.tokens.join("\n"),
            subHtml: state.subHtml,
            subScript: state.subScript,
            subCss: state.subCss,
        });
    });
    router.put("/api/tokens", (req, res) => {
        // Require login for API access
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).json({ error: "Login required" });
        }
        if (!tokenLibrary) {
            return res.status(501).json({ error: "Token library unavailable" });
        }
        const navn = String(req.body?.navn ?? "").trim();
        if (!navn) {
            return res.status(400).json({ error: "Missing navn" });
        }
        const systemParam = String(req.body?.system ?? "generelt");
        const systemCode = mapSystemCode(systemParam || "generelt");
        const tokens = parseTokenLines(req.body?.tokens ?? req.body?.tokensText);
        const updates = {};
        if (req.body?.tokens !== undefined || req.body?.tokensText !== undefined) {
            updates.tokens = tokens;
        }
        if (req.body?.subHtml !== undefined)
            updates.subHtml = String(req.body.subHtml ?? "");
        if (req.body?.subScript !== undefined)
            updates.subScript = String(req.body.subScript ?? "");
        if (req.body?.subCss !== undefined)
            updates.subCss = String(req.body.subCss ?? "");
        if (updates.tokens === undefined &&
            updates.subHtml === undefined &&
            updates.subScript === undefined &&
            updates.subCss === undefined) {
            return res.status(400).json({ error: "No updates provided" });
        }
        const state = tokenLibrary.setState(navn, systemCode, updates);
        if (tokenService && updates.tokens) {
            tokenService.setTokens(navn, systemCode, state.tokens);
        }
        return res.json(state);
    });
    const getGameBackupContext = (req, res) => {
        const username = String(req.session?.username || "").trim();
        if (!username) {
            res.status(401).json({ error: "Login required", code: "LOGIN_REQUIRED" });
            return null;
        }
        const activeGame = getActiveGmGame(username);
        if (!activeGame) {
            res.status(403).json({
                error: "Only the GM of the active game can export or restore a complete game",
                code: "ACTIVE_GAME_GM_REQUIRED",
            });
            return null;
        }
        if (!options.usersRoot) {
            res.status(503).json({ error: "User storage is not configured", code: "STORAGE_UNAVAILABLE" });
            return null;
        }
        const safeUsername = username.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!safeUsername || safeUsername === "." || safeUsername === "..") {
            res.status(400).json({ error: "Invalid user storage identity", code: "INVALID_USER" });
            return null;
        }
        return {
            username,
            activeGame,
            userHome: path.join(options.usersRoot, safeUsername),
            operationKey: `${safeUsername}:${activeGame.name}`,
        };
    };
    const sendGameBackupError = (res, error) => {
        const status = Number(error?.status);
        const safeStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
        const code = String(error?.code || "GAME_BACKUP_FAILED");
        const message = safeStatus >= 500 && !(error instanceof gameBackupService_1.GameBackupError)
            ? "Complete game backup operation failed"
            : String(error?.message || "Complete game backup operation failed");
        if (!res.headersSent) {
            return res.status(safeStatus).json({ error: message, code });
        }
        res.destroy(error instanceof Error ? error : new Error(message));
    };
    router.post("/api/game-backup/export", async (req, res) => {
        const context = getGameBackupContext(req, res);
        if (!context) return;
        if (gameBackupOperations.has(context.operationKey)) {
            return res.status(409).json({
                error: "A complete game backup operation is already running",
                code: "BACKUP_BUSY",
            });
        }
        gameBackupOperations.add(context.operationKey);
        try {
            const room = req.body?.room && typeof req.body.room === "object" && !Array.isArray(req.body.room)
                ? req.body.room
                : null;
            const gameId = gameBackupService_1.sanitizeGameBackupScopeId(context.activeGame.name);
            const roomId = gameBackupService_1.sanitizeGameBackupScopeId(room?.id, "default");
            const roots = await gameBackupService_1.discoverGameBackupRoots({
                userHome: context.userHome,
                gameId,
                roomId,
            });
            const manifest = await gameBackupService_1.buildGameBackupManifest({
                userHome: context.userHome,
                roots,
                sourceUsername: context.username,
                room,
                game: {
                    name: context.activeGame.name,
                    id: gameId,
                    gm: context.activeGame.game.gm,
                    system: context.activeGame.game.system,
                    players: context.activeGame.game.players || {},
                    broadcast: context.activeGame.game.broadcast || {},
                    broadcastInitialized: context.activeGame.game.broadcastInitialized,
                    created: context.activeGame.game.created,
                    defaultSheet: context.activeGame.game.defaultSheet,
                },
            });
            const safeFilename = `${gameId}-${new Date().toISOString().replace(/[:.]/g, "-")}${gameBackupService_1.GAME_BACKUP_EXTENSION}`;
            const archiveBytes = gameBackupService_1.gameBackupArchiveHeaderSize(manifest) + manifest.totalBytes;
            res.status(200);
            res.set("Content-Type", gameBackupService_1.GAME_BACKUP_MEDIA_TYPE);
            res.set("Content-Disposition", `attachment; filename="${safeFilename}"`);
            res.set("Content-Length", String(archiveBytes));
            res.set("Cache-Control", "no-store");
            res.set("X-Vellum-Content-Hash", manifest.contentHash);
            res.set("X-Vellum-File-Count", String(manifest.fileCount));
            res.set("X-Vellum-Content-Bytes", String(manifest.totalBytes));
            await gameBackupService_1.writeGameBackupArchive(res, manifest, context.userHome);
            res.end();
        } catch (error) {
            console.error("[game-backup] Export failed:", error);
            sendGameBackupError(res, error);
        } finally {
            gameBackupOperations.delete(context.operationKey);
        }
    });
    router.post("/api/game-backup/import", async (req, res) => {
        const context = getGameBackupContext(req, res);
        if (!context) return;
        if (gameBackupOperations.has(context.operationKey)) {
            return res.status(409).json({
                error: "A complete game backup operation is already running",
                code: "BACKUP_BUSY",
            });
        }
        gameBackupOperations.add(context.operationKey);
        try {
            const gameId = gameBackupService_1.sanitizeGameBackupScopeId(context.activeGame.name);
            const result = await gameBackupService_1.restoreGameBackupArchive({
                input: req,
                targetHome: context.userHome,
                expectedGameId: gameId,
                expectedGameName: context.activeGame.name,
                commitMetadata: async (manifest) => {
                    if (manifest.game.gm !== context.username) {
                        throw new gameBackupService_1.GameBackupError(
                            "GM_MISMATCH",
                            "Backup belongs to a different GM",
                            409,
                        );
                    }
                    if (gameMetadataRestoreCommitInProgress) {
                        throw new gameBackupService_1.GameBackupError(
                            "BACKUP_BUSY",
                            "Another game restore is committing metadata",
                            409,
                        );
                    }
                    gameMetadataRestoreCommitInProgress = true;
                    try {
                        const restoredGame = {
                            system: manifest.game.system,
                            gm: context.username,
                            players: manifest.game.players,
                            broadcast: manifest.game.broadcast,
                            broadcastInitialized: manifest.game.broadcastInitialized,
                            created: manifest.game.created,
                            defaultSheet: manifest.game.defaultSheet,
                        };
                        const persistedGames = {};
                        for (const [name, game] of games) {
                            persistedGames[name] = name === context.activeGame.name ? restoredGame : game;
                        }
                        const serialized = Buffer.from(JSON.stringify(persistedGames, null, 2), "utf8");
                        await atomicFileWrite_1.writeFileAtomically({
                            targetPath: gamesFilePath,
                            transactionRoot: path.dirname(gamesFilePath),
                            buffer: serialized,
                            expectedSize: serialized.length,
                            priority: "critical",
                        });
                        games.set(context.activeGame.name, restoredGame);
                        try {
                            syncGameBroadcastToSessionStore(restoredGame, sessionStore);
                        } catch (syncError) {
                            console.warn("[game-backup] Restored game metadata but could not refresh broadcast sessions:", syncError);
                        }
                    } finally {
                        gameMetadataRestoreCommitInProgress = false;
                    }
                },
            });
            res.set("Cache-Control", "no-store");
            return res.json({
                ok: true,
                schema: result.manifest.schema,
                game: result.manifest.game.name,
                room: result.manifest.room,
                fileCount: result.fileCount,
                totalBytes: result.totalBytes,
                contentHash: result.restoredContentHash,
                verified: result.restoredContentHash === result.manifest.contentHash,
                roomFileIncluded: result.manifest.roots.some((root) => root.kind === "room-definition"),
            });
        } catch (error) {
            console.error("[game-backup] Restore failed:", error);
            return sendGameBackupError(res, error);
        } finally {
            gameBackupOperations.delete(context.operationKey);
        }
    });
    const handleChangePassword = async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).type("text/plain").send("Method not allowed");
        }
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).type("text/plain").send("Ikke logget inn");
        }
        const { oldPassword, newPassword } = req.body || {};
        if (!oldPassword || !newPassword) {
            return res.status(400).type("text/plain").send("All password fields are required");
        }
        const passwordError = validatePasswordStrength(newPassword);
        if (passwordError) {
            return res.status(400).type("text/plain").send(passwordError);
        }
        const user = users.get(req.session.username);
        if (!user || !await bcrypt.compare(oldPassword, user.passwordHash)) {
            return res.status(401).type("text/plain").send("Gammelt passord er feil");
        }
        user.passwordHash = await bcrypt.hash(newPassword, 10);
        saveUsers();
        console.log("[auth] Password changed");
        return res.type("text/plain").send("Passord endret");
    };
    router.get("/api/entropy/status", (req, res) => {
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).json({ error: "Login required" });
        }
        if (!verifiableEntropyCoordinator) {
            return res.json({ enabled: false });
        }
        const entropyIsAdmin = isSlUsername(String(req.session?.username || ""))
            || isSlUsername(String(req.session?.displayName || ""));
        return res.json(entropyIsAdmin
            ? verifiableEntropyCoordinator.getStatus()
            : verifiableEntropyCoordinator.getPublicStatus());
    });
    router.get("/api/entropy/proofs/:rollId", (req, res) => {
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).json({ error: "Login required" });
        }
        if (!verifiableEntropyCoordinator) {
            return res.status(404).json({ error: "Verifiable entropy unavailable" });
        }
        const proof = verifiableEntropyCoordinator.getProof(String(req.params.rollId || ""));
        if (!proof) return res.status(404).json({ error: "Proof not found" });
        const sessionIds = [
            identityKey(req.session?.username),
            identityKey(req.session?.displayName),
        ].filter(Boolean);
        const transcript = proof?.transcript || {};
        const proofIds = [
            identityKey(transcript.loginUsername),
            identityKey(transcript.player),
        ].filter(Boolean);
        const canViewFullProof = isSlUsername(String(req.session?.username || ""))
            || isSlUsername(String(req.session?.displayName || ""))
            || sessionIds.some((sessionId) => proofIds.includes(sessionId));
        return res.json(canViewFullProof
            ? verifiableEntropyCoordinator.getFullProofForResponse(proof)
            : verifiableEntropyCoordinator.getRedactedProofForResponse(proof));
    });
    router.post("/api/entropy/verify", (req, res) => {
        if (!req.session?.isPlayer && !req.session?.isGM) {
            return res.status(401).json({ error: "Login required" });
        }
        if (!verifiableEntropyCoordinator) {
            return res.status(404).json({ error: "Verifiable entropy unavailable" });
        }
        return res.json(verifiableEntropyCoordinator.verifyProof(req.body));
    });
    router.all("/", async (req, res) => {
        let kom = String(req.query.kom ?? "").toUpperCase();
        if (!kom && req.query.terning !== undefined) {
            kom = "RND";
        }
        if (gameMetadataRestoreCommitInProgress && kom.startsWith("GAME")) {
            res.set("Retry-After", "1");
            return res.status(503).type("text/plain").send("Game restore metadata commit in progress; retry shortly");
        }
        attachUserOperationDiagnostics(req, res, kom);

        // Handle authentication endpoints that don't need navn parameter
        if (kom === "LOGIN" || kom === "REGISTER" || kom === "CHECKSESSION" || kom === "LISTUSERS" || kom === "REFRESHSESSION" || kom === "FORGETDEVICE" || kom === "CHANGEPASSWORD") {
            switch (kom) {
                case "LISTUSERS": {
                    // SL only: List all registered users
                    console.log(`[LISTUSERS] Request received, isGM=${req.session?.isGM}, users.size=${users.size}`);
                    if (!req.session?.isGM) {
                        console.log(`[LISTUSERS] Rejected - not GM`);
                        return res.status(403).type("text/plain").send("Kun SL kan liste brukere");
                    }
                    const userList: string[] = [];
                    users.forEach((user, uname) => {
                        console.log(`[LISTUSERS] Found user: ${uname}`);
                        const displayInfo = user.displayName !== uname ? ` (${user.displayName})` : '';
                        userList.push(`${uname}${displayInfo}`);
                    });
                    console.log(`[LISTUSERS] Returning ${userList.length} users: ${userList.join(', ')}`);
                    if (userList.length === 0) {
                        return res.type("text/plain").send("Ingen brukere registrert");
                    }
                    return res.type("text/plain").send(userList.join('\n'));
                }
                case "LOGIN": {
                    // Handle user login (POST only)
                    if (req.method !== "POST") {
                        return res.status(405).type("text/plain").send("Method not allowed");
                    }
                    const loginStartedAt = Date.now();
                    const journey = options.journeyAuditService;
                    const journeyId = journey?.createJourneyId?.() || "";
                    if (journeyId) res.set("X-TSim-Journey-Id", journeyId);
                    const { username, password, rememberDevice, deviceLabel } = req.body;
                    if (!username || !password) {
                        recordJourney(journey, { journeyId, stage: "failed", source: "server", outcome: "failed", code: "LOGIN_FIELDS_MISSING", ip: getClientIp(req) });
                        return res.status(400).type("text/plain").send("Brukernavn og passord må fylles ut");
                    }
                    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
                    const wantsRememberedDevice = parseBooleanFlag(rememberDevice);

                    // Check if this IP+username is locked out
                    const lockStatus = isLoginLocked(clientIp, username);
                    if (lockStatus.locked) {
                        const minutes = Math.ceil(lockStatus.remainingSeconds / 60);
                        console.log("[auth] Login blocked by lockout");
                        recordJourney(journey, { journeyId, stage: "failed", source: "server", outcome: "failed", username, code: "LOGIN_LOCKED", ip: clientIp });
                        return res.status(429).type("text/plain").send(`For mange mislykkede forsøk. Prøv igjen om ${minutes} minutt${minutes === 1 ? '' : 'er'}.`);
                    }

                    const user = users.get(username);
                    const passwordStartedAt = Date.now();
                    const passwordAccepted = !!user && !(req.playerListener && (user.isSL || user.isGM)) &&
                        await bcrypt.compare(password, user.passwordHash);
                    const passwordDurationMs = Date.now() - passwordStartedAt;
                    if (!passwordAccepted) {
                        // Record failed attempt
                        const result = recordFailedLogin(clientIp, username);
                        if (result.locked) {
                            console.log("[auth] Login failed, lockout started");
                            recordJourney(journey, { journeyId, stage: "failed", source: "server", outcome: "failed", username, elapsedMs: passwordDurationMs, code: "LOGIN_LOCKED", ip: clientIp });
                            return res.status(429).type("text/plain").send("For mange mislykkede forsøk. Kontoen er låst i 15 minutter.");
                        }
                        console.log("[auth] Login failed");
                        recordJourney(journey, { journeyId, stage: "failed", source: "server", outcome: "failed", username, elapsedMs: passwordDurationMs, code: "LOGIN_REJECTED", ip: clientIp });
                        return res.status(401).type("text/plain").send(`Ugyldig brukernavn eller passord (${result.attemptsRemaining} forsøk igjen)`);
                    }

                    recordJourney(journey, {
                        journeyId,
                        stage: "auth-accepted",
                        source: "server",
                        outcome: "ok",
                        username: user.username,
                        elapsedMs: passwordDurationMs,
                        ip: clientIp,
                    });

                    // Successful login - clear any failed attempts
                    clearLoginAttempts(clientIp, username);

                    applyAuthenticatedSession(req, user);
                    ensureUserHomeDir(options.usersRoot, user.username);
                    const sessionSaveStartedAt = Date.now();
                    return saveSessionAndRespond(req, res, async () => {
                        const sessionDurationMs = Date.now() - sessionSaveStartedAt;
                        recordJourney(journey, {
                            journeyId,
                            stage: "session-saved",
                            source: "server",
                            outcome: "ok",
                            username: user.username,
                            elapsedMs: sessionDurationMs,
                            ip: clientIp,
                        });
                        const tokenStartedAt = Date.now();
                        const existingToken = options.refreshTokenStore
                            ? getCookieValue(req, refreshName(req))
                            : "";
                        const existingResolution = existingToken && options.refreshTokenStore
                            ? options.refreshTokenStore.resolveToken(existingToken)
                            : { ok: false as const, reason: "missing" as const };
                        const existingRecord = existingResolution.ok ? existingResolution.record : null;
                        const hasSameUserRememberedDevice =
                            !!existingRecord && existingRecord.username === user.username;

                        if (options.refreshTokenStore) {
                            if (existingToken && existingResolution.ok && !hasSameUserRememberedDevice) {
                                await options.refreshTokenStore.revokeToken(existingToken);
                            }
                        }
                        if (wantsRememberedDevice && options.refreshTokenStore) {
                            try {
                                if (hasSameUserRememberedDevice) {
                                    setRefreshCookie(req, res, existingToken, existingRecord.expiresAt - Date.now());
                                } else {
                                    const issued = await options.refreshTokenStore.issueToken({
                                        username: user.username,
                                        deviceLabel: deriveRememberedDeviceLabel(req, deviceLabel),
                                        userAgent: req.get("user-agent") ?? "",
                                        ipHint: clientIp,
                                        expiresInMs: REFRESH_TOKEN_TTL_MS,
                                    });
                                    setRefreshCookie(req, res, issued.token, issued.record.expiresAt - Date.now());
                                }
                            } catch (error) {
                                console.warn("[auth] Refresh token issue failed");
                                clearRefreshCookie(req, res);
                            }
                        } else if (hasSameUserRememberedDevice) {
                            setRefreshCookie(req, res, existingToken, existingRecord.expiresAt - Date.now());
                        } else {
                            clearRefreshCookie(req, res);
                        }
                        const tokenDurationMs = Date.now() - tokenStartedAt;
                        res.set("Server-Timing", `password;dur=${passwordDurationMs}, session;dur=${sessionDurationMs}, token;dur=${tokenDurationMs}, total;dur=${Date.now() - loginStartedAt}`);
                        if (user.isSL) {
                            console.log("[auth] Administrator login succeeded");
                            return res.type("text/plain").send(buildSessionStateResponse(req));
                        }
                        if (user.isGM) {
                            console.log("[auth] GM login succeeded");
                            return res.type("text/plain").send(buildSessionStateResponse(req));
                        }
                        console.log("[auth] Player login succeeded");
                        return res.type("text/plain").send(buildSessionStateResponse(req));
                    }, (error) => {
                        recordJourney(journey, {
                            journeyId,
                            stage: "failed",
                            source: "server",
                            outcome: "failed",
                            username: user.username,
                            elapsedMs: Date.now() - sessionSaveStartedAt,
                            code: "SESSION_SAVE_FAILED",
                            detail: error.message,
                            ip: clientIp,
                        });
                    });
                }
                case "REFRESHSESSION": {
                    if (req.method !== "POST") {
                        return res.status(405).type("text/plain").send("Method not allowed");
                    }
                    if (!options.refreshTokenStore) {
                        clearRefreshCookie(req, res);
                        return res.status(501).type("text/plain").send("Refresh sessions not enabled");
                    }
                    const rawToken = getCookieValue(req, refreshName(req));
                    if (!rawToken) {
                        console.warn("[auth] REFRESHSESSION missing cookie");
                        clearRefreshCookie(req, res);
                        return res.status(401).type("text/plain").send("Missing refresh cookie");
                    }
                    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
                    const rotated = await options.refreshTokenStore.rotateToken({
                        token: rawToken,
                        userAgent: req.get("user-agent") ?? "",
                        ipHint: clientIp,
                        expiresInMs: REFRESH_TOKEN_TTL_MS,
                    });
                    if (!rotated.ok) {
                        if (rotated.reason === "concurrent") {
                            console.log("[auth] REFRESHSESSION concurrent rotation; retry allowed");
                            return res.status(409).type("text/plain").send("Refresh already in progress");
                        }
                        console.warn("[auth] REFRESHSESSION rejected");
                        clearRefreshCookie(req, res);
                        return res.status(401).type("text/plain").send(`Refresh token rejected: ${rotated.reason}`);
                    }
                    const user = users.get(rotated.record.username);
                    if (!user || (req.playerListener && (user.isSL || user.isGM))) {
                        await options.refreshTokenStore.revokeFamily(rotated.record.familyId);
                        console.warn("[auth] REFRESHSESSION account unavailable");
                        clearRefreshCookie(req, res);
                        return res.status(401).type("text/plain").send("Refresh token user missing");
                    }
                    applyAuthenticatedSession(req, user);
                    ensureUserHomeDir(options.usersRoot, user.username);
                    return saveSessionAndRespond(req, res, () => {
                        setRefreshCookie(req, res, rotated.token, rotated.record.expiresAt - Date.now());
                        return res.type("text/plain").send(buildSessionStateResponse(req));
                    });
                }
                case "FORGETDEVICE": {
                    if (req.method !== "POST") {
                        return res.status(405).type("text/plain").send("Method not allowed");
                    }
                    const rawToken = getCookieValue(req, refreshName(req));
                    clearRefreshCookie(req, res);
                    if (!options.refreshTokenStore || !rawToken) {
                        return res.type("text/plain").send("No remembered device");
                    }
                    const revoked = await options.refreshTokenStore.revokeToken(rawToken);
                    if (!revoked) {
                        return res.type("text/plain").send("No remembered device");
                    }
                    return res.type("text/plain").send("Remembered device cleared");
                }
                case "CHANGEPASSWORD": {
                    return handleChangePassword(req, res);
                }
                case "REGISTER": {
                    // Registration disabled - only SL can create accounts via useradd command
                    return res.status(403).type("text/plain").send("Registrering er deaktivert. Kontakt spilleder for å få en konto.");
                }
                case "CHECKSESSION": {
                    // Check if current session is valid
                    if (req.session?.isPlayer || req.session?.isGM) {
                        return res.type("text/plain").send(buildSessionStateResponse(req));
                    }
                    return res.status(401).type("text/plain").send("Not logged in");
                }
            }
        }

        if (options.vttFeaturesEnabled === false && VTT_ONLY_KOMS.has(kom)) {
            res.set("X-TSim-Error-Code", "TSIM_FEATURE_DISABLED");
            const feature = kom === "RND" || kom === "C" || kom === "FP" || kom === "ENTROPY"
                ? "dice"
                : "vtt";
            return res.status(409).type("text/plain").send(
                `TSIM_FEATURE_DISABLED|${feature}|This command is disabled by the active deployment profile`,
            );
        }

        // For all other commands, navn is required
        let navn = String(req.query.navn ?? "").trim();
        if (!navn && options.defaultGmName) {
            navn = options.defaultGmName;
        }
        if (!navn) {
            return res.status(400).type("text/plain").send("Missing navn");
        }

        // SECURITY: All commands beyond this point require login
        // Only LOGIN, CHECKSESSION, REFRESHSESSION, FORGETDEVICE, REGISTER are accessible without session
        if (!ensureSessionAuth(req, res)) {
            return;
        }

        // Login username for game/broadcast routing (activeGames is keyed by login username,
        // not display name). Falls back to navn if session username is unavailable.
        const loginUsername: string = req.session?.username || navn;

        const system = String(req.query.system ?? "").toLowerCase();
        const systemCode = mapSystemCode(system || "generelt");
        const browserParam = String(req.query.browser ?? "").trim();
        const versionParam = String(req.query.version ?? "").trim();
        const browsertagParam = String(req.query.browsertag ?? "").trim();
        const mdvcVersionParam = String(req.query.mdvcversion ?? "").trim();

        // Determine browser info: client-sent params take priority, then preserve existing, then detect
        let browser: string | undefined;
        let version: string | undefined;

        if (mdvcVersionParam) {
            // MDVC legacy client
            browser = "MDVC";
            version = mdvcVersionParam;
        } else if (browserParam) {
            // Client explicitly sent browser info (kom=R)
            browser = browserParam;
            version = versionParam;
        } else if (browsertagParam) {
            // Check if this browsertag already has browser info stored
            const session = sessionStore.getOrCreate(navn);
            const existingTag = session.activeBrowsertags.get(browsertagParam);
            if (existingTag?.browser) {
                // Preserve existing browser info instead of re-detecting
                browser = existingTag.browser;
                version = existingTag.version;
            } else {
                // New browsertag, detect from User-Agent
                const detected = detectClient(req.get("user-agent") ?? undefined);
                browser = detected.browser;
                version = detected.version;
            }
        } else {
            // No browsertag, detect from User-Agent
            const detected = detectClient(req.get("user-agent") ?? undefined);
            browser = detected.browser;
            version = detected.version;
        }

        // Always update heartbeat to track connection, but kom=T is not "activity"
        sessionStore.heartbeat(navn, {
            browser: browser || undefined,
            version: version || undefined,
            ip: req.ip,
            browsertag: browsertagParam || undefined,
            isActivity: kom !== "T", // kom=T doesn't reset idle timer
            username: req.session?.username || undefined,
        });
        switch (kom) {
            case "R": {
                sessionStore.getOrCreate(navn);
                sessionStore.resetDelivery(navn, browsertagParam);
                ensureGlobalBroadcastFor(navn);
                return res.type("text/plain").send("OK");
            }
            case "LOGOUT": {
                // Destroy the session (logout)
                console.log("[auth] LOGOUT requested");
                if (req.session) {
                    req.session.destroy((err) => {
                        if (err) {
                            return res.status(500).type("text/plain").send("Logout failed");
                        }
                        res.clearCookie(req.adminListener ? 'tsim.admin.sid' : 'tsim.sid');
                        return res.type("text/plain").send("Logged out");
                    });
                } else {
                    return res.type("text/plain").send("No active session");
                }
                return;
            }
            case "SESSIONTIME": {
                // Set session expiry time in hours
                if (!req.session?.isPlayer && !req.session?.isGM) {
                    return res.status(401).type("text/plain").send("Ikke logget inn");
                }
                const hoursParam = String(req.query.hours || "").trim();
                if (!hoursParam) {
                    // Show current setting
                    const user = users.get(req.session.username);
                    const currentHours = user?.sessionMaxAge ? Math.round(user.sessionMaxAge / (60 * 60 * 1000)) : 24;
                    return res.type("text/plain").send(`Session varighet: ${currentHours} timer`);
                }
                const hours = parseInt(hoursParam, 10);
                if (isNaN(hours) || hours < 1 || hours > 720) { // 1 hour to 30 days
                    return res.status(400).type("text/plain").send("Ugyldig verdi. Må være mellom 1 og 720 timer (30 dager)");
                }
                const maxAgeMs = hours * 60 * 60 * 1000;
                // Update user record
                const user = users.get(req.session.username);
                if (user) {
                    user.sessionMaxAge = maxAgeMs;
                    saveUsers();
                }
                // Apply to current session immediately
                if (req.session.cookie) {
                    req.session.cookie.maxAge = maxAgeMs;
                }
                console.log("[auth] Session lifetime changed");
                return res.type("text/plain").send(`Session varighet satt til ${hours} timer`);
            }
            case "CHANGENAME": {
                // Change display name for current user
                if (!req.session?.isPlayer && !req.session?.isGM) {
                    return res.status(401).type("text/plain").send("Ikke logget inn");
                }
                const newName = String(req.query.newname || "").trim();
                if (!newName) {
                    return res.status(400).type("text/plain").send("Ugyldig navn");
                }
                if (isReservedIdentityName(newName)) {
                    return res.status(400).type("text/plain").send("Dette navnet er reservert");
                }
                if (identityNameTakenByAnother(newName, req.session.username)) {
                    return res.status(400).type("text/plain").send("Navnet er allerede i bruk av en annen bruker");
                }
                req.session.displayName = newName;
                // Update stored user record
                const user = users.get(req.session.username);
                if (user) {
                    user.displayName = newName;
                    saveUsers();
                }
                console.log("[auth] Display name changed");
                return res.type("text/plain").send("OK");
            }
            case "CHANGEPASSWORD": {
                return handleChangePassword(req, res);
            }
            case "CHANGEUSERNAME": {
                // Change username for current player (POST only, not allowed for SL)
                if (req.method !== "POST") {
                    return res.status(405).type("text/plain").send("Method not allowed");
                }
                if (!req.session?.isPlayer) {
                    return res.status(403).type("text/plain").send("Kun spillere kan endre brukernavn");
                }
                const { newUsername, password } = req.body;
                if (!newUsername || !password) {
                    return res.status(400).type("text/plain").send("Alle feltene må fylles ut");
                }
                const oldUsername = req.session.username;
                const user = users.get(oldUsername);
                if (!user || !await bcrypt.compare(password, user.passwordHash)) {
                    return res.status(401).type("text/plain").send("Feil passord");
                }
                // Check if new username is reserved
                if (isReservedIdentityName(newUsername)) {
                    return res.status(400).type("text/plain").send("Dette brukernavnet er reservert");
                }
                // Check if new username is already taken
                if (users.has(newUsername) || identityNameTakenByAnother(newUsername, oldUsername)) {
                    return res.status(400).type("text/plain").send("Brukernavnet er allerede i bruk");
                }
                // Update storage: remove old, add new
                users.delete(oldUsername);
                user.username = newUsername;
                users.set(newUsername, user);
                saveUsers();
                // Update session
                req.session.username = newUsername;
                req.session.save();
                console.log("[auth] Login name changed");
                return res.type("text/plain").send("Brukernavn endret");
            }
            case "USERADD": {
                // SL only: Create new user (POST only)
                if (req.method !== "POST") {
                    return res.status(405).type("text/plain").send("Method not allowed");
                }
                if (!req.session?.isGM) {
                    return res.status(403).type("text/plain").send("Kun SL kan opprette brukere");
                }
                const { username, password, isGM, role } = req.body;
                if (!username || !password) {
                    return res.status(400).type("text/plain").send("Brukernavn og passord må fylles ut");
                }
                const passwordError = validatePasswordStrength(password);
                if (passwordError) {
                    return res.status(400).type("text/plain").send(passwordError);
                }
                if (isReservedIdentityName(username)) {
                    return res.status(400).type("text/plain").send("Dette brukernavnet er reservert");
                }
                if (users.has(username) || identityNameTakenByAnother(username)) {
                    return res.status(400).type("text/plain").send("Brukernavnet er allerede i bruk");
                }
                const normalizedRole = typeof role === "string" ? role.trim().toUpperCase() : "";
                if (normalizedRole && normalizedRole !== "GM" && normalizedRole !== "PLAYER") {
                    return res.status(400).type("text/plain").send("Ugyldig rolle. Bruk GM eller PLAYER");
                }
                const gmFlagFromBody = isGM === true ||
                    (typeof isGM === "string" && ["1", "true", "yes", "on", "gm"].includes(isGM.trim().toLowerCase()));
                const isGmUser = normalizedRole === "GM" || gmFlagFromBody;
                const passwordHash = await bcrypt.hash(password, 10);
                users.set(username, {
                    username,
                    passwordHash,
                    displayName: username,
                    isSL: false,
                    isGM: isGmUser,
                    quotaBytes: webdavService_1.DEFAULT_QUOTA,
                });
                saveUsers();
                ensureUserHomeDir(options.usersRoot, username);
                console.log("[auth] Account created");
                return res.type("text/plain").send(`Bruker '${username}' opprettet${isGmUser ? " som GM" : ""}`);
            }
            case "USERDEL": {
                // SL only: Delete user (POST only)
                if (req.method !== "POST") {
                    return res.status(405).type("text/plain").send("Method not allowed");
                }
                if (!req.session?.isGM) {
                    return res.status(403).type("text/plain").send("Kun SL kan slette brukere");
                }
                const { username } = req.body;
                if (!username) {
                    return res.status(400).type("text/plain").send("Brukernavn må fylles ut");
                }
                if (username === "SL") {
                    return res.status(400).type("text/plain").send("Kan ikke slette SL-kontoen");
                }
                if (!users.has(username)) {
                    return res.status(404).type("text/plain").send("Bruker ikke funnet");
                }
                users.delete(username);
                clearActiveGame(username);
                saveUsers();
                console.log("[auth] Account deleted");
                return res.type("text/plain").send(`Bruker '${username}' slettet`);
            }
            case "PASSWD_USER": {
                // SL only: Change another user's password (POST only)
                if (req.method !== "POST") {
                    return res.status(405).type("text/plain").send("Method not allowed");
                }
                if (!req.session?.isGM) {
                    return res.status(403).type("text/plain").send("Kun SL kan endre andres passord");
                }
                const { username, newPassword } = req.body;
                if (!username || !newPassword) {
                    return res.status(400).type("text/plain").send("Brukernavn og passord må fylles ut");
                }
                const passwordError = validatePasswordStrength(newPassword);
                if (passwordError) {
                    return res.status(400).type("text/plain").send(passwordError);
                }
                const user = users.get(username);
                if (!user) {
                    return res.status(404).type("text/plain").send("Bruker ikke funnet");
                }
                user.passwordHash = await bcrypt.hash(newPassword, 10);
                saveUsers();
                console.log("[auth] Account password reset");
                return res.type("text/plain").send(`Passord endret for '${username}'`);
            }

            // ---- Group commands ----
            case "GROUPADD": {
                if (!ensureSessionAuth(req, res)) return;
                if (!req.session?.isGM) return res.status(403).type("text/plain").send("Only GM can create groups");
                const grpName = String(req.query.name ?? req.body?.name ?? "").trim().toLowerCase();
                if (!grpName || !/^[a-z0-9_-]{2,32}$/.test(grpName)) {
                    return res.status(400).type("text/plain").send("Invalid group name (2-32 chars, lowercase alphanumeric, dash, underscore)");
                }
                if (groups.has(grpName)) {
                    return res.status(409).type("text/plain").send(`Group '${grpName}' already exists`);
                }
                const grpCreator = req.session.username;
                groups.set(grpName, { name: grpName, members: [grpCreator], owner: grpCreator });
                // Add to creator's groups list
                const creatorUser = users.get(grpCreator);
                if (creatorUser) {
                    if (!Array.isArray(creatorUser.groups)) creatorUser.groups = [];
                    if (!creatorUser.groups.includes(grpName)) creatorUser.groups.push(grpName);
                    saveUsers();
                }
                saveGroups();
                console.log("[groups] Group created");
                return res.type("text/plain").send(`Group '${grpName}' created`);
            }
            case "GROUPDEL": {
                if (!ensureSessionAuth(req, res)) return;
                if (!req.session?.isGM) return res.status(403).type("text/plain").send("Only GM can delete groups");
                const gdName = String(req.query.name ?? req.body?.name ?? "").trim().toLowerCase();
                if (!gdName) return res.status(400).type("text/plain").send("Missing group name");
                if (gdName === "users") return res.status(400).type("text/plain").send("Cannot delete the default 'users' group");
                const gdGroup = groups.get(gdName);
                if (!gdGroup) return res.status(404).type("text/plain").send(`Group '${gdName}' not found`);
                const gdUser = req.session.username;
                // Remove group from all members' groups lists
                for (const memberName of gdGroup.members) {
                    const memberUser = users.get(memberName);
                    if (memberUser && Array.isArray(memberUser.groups)) {
                        memberUser.groups = memberUser.groups.filter(g => g !== gdName);
                    }
                }
                groups.delete(gdName);
                saveGroups();
                saveUsers();
                console.log("[groups] Group deleted");
                return res.type("text/plain").send(`Group '${gdName}' deleted`);
            }
            case "GROUPMOD": {
                if (!ensureSessionAuth(req, res)) return;
                if (!req.session?.isGM) return res.status(403).type("text/plain").send("Only GM can modify groups");
                const gmName = String(req.query.name ?? req.body?.name ?? "").trim().toLowerCase();
                const gmAction = String(req.query.action ?? req.body?.action ?? "").trim().toLowerCase();
                const gmTargetUser = String(req.query.user ?? req.body?.user ?? "").trim();
                if (!gmName || !gmAction || !gmTargetUser) {
                    return res.status(400).type("text/plain").send("Required: name, action (add/rm), user");
                }
                const gmGroup = groups.get(gmName);
                if (!gmGroup) return res.status(404).type("text/plain").send(`Group '${gmName}' not found`);
                const gmRequester = req.session.username;
                if (!users.has(gmTargetUser)) {
                    return res.status(404).type("text/plain").send(`User '${gmTargetUser}' not found`);
                }
                if (gmAction === "add") {
                    if (gmGroup.members.includes(gmTargetUser)) {
                        return res.type("text/plain").send(`'${gmTargetUser}' is already in group '${gmName}'`);
                    }
                    gmGroup.members.push(gmTargetUser);
                    const targetUserRec = users.get(gmTargetUser);
                    if (targetUserRec) {
                        if (!Array.isArray(targetUserRec.groups)) targetUserRec.groups = [];
                        if (!targetUserRec.groups.includes(gmName)) targetUserRec.groups.push(gmName);
                    }
                    saveGroups();
                    saveUsers();
                    console.log("[groups] Member added");
                    return res.type("text/plain").send(`Added '${gmTargetUser}' to group '${gmName}'`);
                } else if (gmAction === "rm" || gmAction === "remove") {
                    gmGroup.members = gmGroup.members.filter(m => m !== gmTargetUser);
                    const targetUserRec = users.get(gmTargetUser);
                    if (targetUserRec && Array.isArray(targetUserRec.groups)) {
                        targetUserRec.groups = targetUserRec.groups.filter(g => g !== gmName);
                    }
                    saveGroups();
                    saveUsers();
                    console.log("[groups] Member removed");
                    return res.type("text/plain").send(`Removed '${gmTargetUser}' from group '${gmName}'`);
                } else {
                    return res.status(400).type("text/plain").send("Action must be 'add' or 'rm'");
                }
            }
            case "GROUPS": {
                if (!ensureSessionAuth(req, res)) return;
                const grpQueryUser = String(req.query.user ?? req.body?.user ?? "").trim();
                const grpRequester = req.session.username;
                const targetUsername = grpQueryUser || grpRequester;
                const userGrps = getUserGroups(targetUsername);
                const lines: string[] = [`Groups for ${targetUsername}:`];
                for (const gn of userGrps) {
                    const g = groups.get(gn);
                    if (g) {
                        lines.push(`  ${g.name} (owner: ${g.owner}, ${g.members.length} members)`);
                    } else {
                        lines.push(`  ${gn} (not found)`);
                    }
                }
                return res.type("text/plain").send(lines.join("\n"));
            }

            case "SU": {
                // SL only: Switch to another user (POST only, uses SL password to authenticate)
                if (req.method !== "POST") {
                    return res.status(405).type("text/plain").send("Method not allowed");
                }
                if (!req.session?.isGM) {
                    return res.status(403).type("text/plain").send("Kun SL kan bytte bruker");
                }
                const { username, slPassword } = req.body;
                if (!username || !slPassword) {
                    return res.status(400).type("text/plain").send("Brukernavn og SL-passord må fylles ut");
                }
                // Verify SL password
                const slUser = users.get("SL");
                if (!slUser || !await bcrypt.compare(slPassword, slUser.passwordHash)) {
                    return res.status(401).type("text/plain").send("Feil SL-passord");
                }
                // Check if target user exists
                const targetUser = users.get(username);
                if (!targetUser) {
                    return res.status(404).type("text/plain").send("Bruker ikke funnet");
                }
                // Switch session to target user
                if (targetUser.isSL || targetUser.isGM) {
                    req.session.isGM = true;
                    req.session.isPlayer = false;
                } else {
                    req.session.isPlayer = true;
                    req.session.isGM = false;
                }
                req.session.username = targetUser.username;
                req.session.displayName = targetUser.displayName;
                req.session.save();
                console.log("[auth] Switched account");
                return res.type("text/plain").send(`Byttet til bruker '${username}'`);
            }
            case "SL": {
                if (!options.legacySlIndex) {
                    return res.status(501).type("text/plain").send("SL page unavailable");
                }
                return res.sendFile(options.legacySlIndex);
            }
            case "V": {
                if (navn.toUpperCase() === "SL") {
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                }
                const status = computeAjaxStatus(sessionStore, navn);
                return res.type("text/plain").send(status);
            }
            case "T": {
                if (navn.toUpperCase() === "SL") {
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                }
                // Extract browsertag for per-client message delivery
                const browsertag = browsertagParam || undefined;

                sessionStore.incrementPending(navn);
                let pollTimer;
                let completed = false;
                const stopTimer = () => {
                    if (pollTimer) {
                        clearInterval(pollTimer);
                        pollTimer = undefined;
                    }
                };
                const cleanup = () => {
                    if (!completed) {
                        completed = true;
                        sessionStore.decrementPending(navn);
                    }
                };
                const deliver = (payload) => {
                    stopTimer();
                    cleanup();
                    sessionStore.markResponse(navn);
                    if (!res.headersSent) {
                        res.type("text/plain").send(payload);
                    }
                };
                req.on("close", () => {
                    stopTimer();
                    cleanup();
                });
                const initialPayload = formatForSlClient(navn, sessionStore.drain(navn, browsertag));
                if (initialPayload !== "OK") {
                    deliver(initialPayload);
                    return;
                }
                const expireAt = Date.now() + MAX_POLL_SECONDS * 1000;
                pollTimer = setInterval(() => {
                    if (sessionStore.hasMessages(navn, browsertag)) {
                        const payload = formatForSlClient(navn, sessionStore.drain(navn, browsertag));
                        deliver(payload);
                        return;
                    }
                    if (Date.now() >= expireAt) {
                        deliver("OK");
                    }
                }, LONG_POLL_TICK_MS);
                return;
            }
            case "U": {
                // Check if there's an active meter display for this user
                const meterDisplay = sessionStore.getMeterDisplay(navn);
                if (meterDisplay) {
                    // Return meter with special prefix so client can handle it directly
                    return res.type("text/plain").send(`METER:${meterDisplay}`);
                }

                const now = Date.now();
                const sessions = sessionStore.enumerate();
                const detailed = String(req.query.detailed ?? "0") === "1";
                const names = [];
                const idle = [];
                const status = [];
                const ips = [];
                const versions = [];
                let index = 0;

                const usernames = [];  // Only used for detailed mode (who -a)

                for (const session of sessions) {
                    const activeWindow = session.id.toUpperCase() === "SL" ? DEFAULT_TIMEOUT_SECONDS * 1000 : DEFAULT_TIMEOUT_SECONDS * 10000;
                    if (now - session.lastHeartbeat > activeWindow) {
                        continue;
                    }

                    const displayName = session.id.replace(/,/g, "\\c") || "-";
                    const username = session.username?.replace(/,/g, "\\c") || "-";

                    if (detailed) {
                        // Show one line per browsertag
                        const activeTags = sessionStore.getActiveBrowsertags(session.id);

                        if (activeTags.length === 0) {
                            // No browsertag info, show user once
                            names.push(displayName);
                            usernames.push(username);
                            idle.push(Math.max(0, Math.floor((now - session.lastPull) / 1000)).toString());
                            status.push(now - session.lastHeartbeat <= DEFAULT_TIMEOUT_SECONDS * 1000 ? "1" : "0");
                            ips.push(normalizeIp(session.ip));
                            if (session.browser) {
                                const label = session.version ? `${session.browser} ${session.version}` : session.browser;
                                versions.push(label.replace(/,/g, "\\c"));
                            } else {
                                versions.push("-");
                            }
                        } else {
                            // Show each browsertag
                            for (const tagInfo of activeTags) {
                                names.push(displayName);
                                usernames.push(username);
                                const idleTime = now - tagInfo.lastActivity; // Use lastActivity for idle display
                                idle.push(Math.max(0, Math.floor(idleTime / 1000)).toString());
                                const connectionAge = now - tagInfo.lastSeen; // Use lastSeen for connection status
                                status.push(connectionAge <= DEFAULT_TIMEOUT_SECONDS * 1000 ? "1" : "0");
                                ips.push(normalizeIp(tagInfo.ip));
                                if (tagInfo.browser) {
                                    const label = tagInfo.version ? `${tagInfo.browser} ${tagInfo.version}` : tagInfo.browser;
                                    versions.push(label.replace(/,/g, "\\c"));
                                } else {
                                    versions.push("-");
                                }
                            }
                        }
                    } else {
                        // Normal mode: one line per user, only display name
                        names.push(displayName);
                        idle.push(Math.max(0, Math.floor((now - session.lastPull) / 1000)).toString());
                        status.push(now - session.lastHeartbeat <= DEFAULT_TIMEOUT_SECONDS * 1000 ? "1" : "0");
                        ips.push(normalizeIp(session.ip));
                        if (session.browser) {
                            const label = session.version ? `${session.browser} ${session.version}` : session.browser;
                            versions.push(label.replace(/,/g, "\\c"));
                        }
                        else {
                            versions.push("-");
                        }
                    }
                    index += 1;
                }
                names.push("");
                idle.push("");
                status.push("");
                ips.push("");
                versions.push("");

                if (detailed) {
                    // who -a: add usernames as 6th column (after versions)
                    usernames.push("");
                    const payload = [
                        names.join("<BR>"),
                        idle.join("<BR>"),
                        status.join("<BR>"),
                        ips.join("<BR>"),
                        versions.join("<BR>"),
                        usernames.join("<BR>"),
                    ].join("<BR>");
                    return res.type("text/plain").send(payload);
                } else {
                    // who: only 5 columns, no usernames
                    const payload = [
                        names.join("<BR>"),
                        idle.join("<BR>"),
                        status.join("<BR>"),
                        ips.join("<BR>"),
                        versions.join("<BR>"),
                    ].join("<BR>");
                    return res.type("text/plain").send(payload);
                }
            }
            case "B": {
                if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                    return;
                }
                let fromRaw = String(req.query.FROM ?? '"ALL"');
                let toRaw = String(req.query.TO ?? '""');
                const onRaw = String(req.query.ON ?? "TRUE");
                let broadcastOn = onRaw.trim().toUpperCase() !== "FALSE";
                const toUpper = toRaw.trim().toUpperCase();
                const fromUpper = fromRaw.trim().toUpperCase();
                const emptyTo = !toUpper || toUpper === '""';
                const onKeyword = fromUpper === 'ON' || fromUpper === '"ON"';
                const offKeyword = fromUpper === 'OFF' || fromUpper === '"OFF"';
                if (emptyTo) {
                    if (onKeyword) {
                        fromRaw = '"ALL"';
                        toRaw = '"ALL"';
                        broadcastOn = true;
                        broadcastStore.setEnabled(true);
                        (0, broadcastConfigStore_1.applyGlobalBroadcast)(sessionStore, true);
                    }
                    else if (offKeyword) {
                        fromRaw = '"ALL"';
                        toRaw = '""';
                        broadcastOn = false;
                        broadcastStore.setEnabled(false);
                        (0, broadcastConfigStore_1.applyGlobalBroadcast)(sessionStore, false);
                    }
                }
                const fromDirective = parseBroadcastDirective(fromRaw);
                const toDirective = parseBroadcastDirective(toRaw);
                const fromNames = fromDirective.mode === "all"
                    ? sessionStore.listNames()
                    : fromDirective.names;
                const uniqueFrom: string[] = [];
                for (const name of fromNames) {
                    const trimmed = String(name || "").trim();
                    if (!trimmed || !hasSessionIdentity(sessionStore, trimmed)) continue;
                    const resolved = resolveSessionIdentity(sessionStore, trimmed);
                    if (!uniqueFrom.some((existing) => identityKey(existing) === identityKey(resolved))) {
                        uniqueFrom.push(resolved);
                    }
                }
                if (uniqueFrom.length === 0) {
                    return res.type("text/plain").send("OK");
                }
                uniqueFrom.forEach((participant) => {
                    sessionStore.updateBroadcast(participant, (config) => {
                        if (toDirective.mode === "all") {
                            config.toAll = broadcastOn;
                            if (!broadcastOn) {
                                config.targets.clear();
                            }
                        }
                        else if (toDirective.mode === "none") {
                            config.toAll = false;
                            config.targets.clear();
                        }
                        else {
                            config.toAll = false;
                            config.targets.clear();
                            const normalizedTargets: string[] = [];
                            for (const name of toDirective.names) {
                                const trimmed = String(name || "").trim();
                                if (!trimmed || !hasSessionIdentity(sessionStore, trimmed)) continue;
                                const target = resolveSessionIdentity(sessionStore, trimmed);
                                if (wasDeliveredIdentity(new Set(getIdentityAliasesFor(sessionStore, participant).map((alias) => identityKey(alias))), sessionStore, target)) continue;
                                if (!normalizedTargets.some((existing) => identityKey(existing) === identityKey(target))) {
                                    normalizedTargets.push(target);
                                }
                            }
                            normalizedTargets.forEach((target) => {
                                config.targets.add(target);
                            });
                        }
                    });
                });
                return res.type("text/plain").send("OK");
            }
            case "W": {
                const targetParam = typeof req.query.TO === "string" ? req.query.TO : "";
                const targetRaw = targetParam.trim();
                const messageRaw = String(req.query.MSG ?? "").trim();
                if (!targetRaw) {
                    return res.status(400).type("text/plain").send("Missing TO");
                }
                if (!messageRaw) {
                    return res.status(400).type("text/plain").send("Missing MSG");
                }
                const timestamp = formatLegacyTimestamp(new Date());
                const sanitizedMessage = escapeMessage(messageRaw);
                if (navn.toUpperCase() === "SL") {
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                    const recipients: string[] = [];
                    const missing: string[] = [];
                    if (targetRaw.toUpperCase() === "ALL") {
                        // Send to all connected users
                        for (const name of sessionStore.listNames()) {
                            const escapedRecipient = escapeName(name);
                            const payload = `#,${escapedRecipient},${systemCode},${timestamp},WRITE,all,SL,${sanitizedMessage}`;
                            sessionStore.sendTo(name, payload);
                            recipients.push(name);
                        }
                    } else {
                        // Send to specific target(s)
                        const targets = targetRaw.split(",").map((t) => t.trim()).filter((t) => t.length > 0);
                        for (const target of targets) {
                            if (sessionStore.has(target)) {
                                const escapedRecipient = escapeName(target);
                                const payload = `#,${escapedRecipient},${systemCode},${timestamp},WRITE,${escapedRecipient},SL,${sanitizedMessage}`;
                                sessionStore.sendTo(target, payload);
                                recipients.push(target);
                            } else {
                                missing.push(target);
                            }
                        }
                    }
                    // Also send a copy to SL's own queue for logging
                    const slSummary = recipients.length > 0 ? (targetRaw.toUpperCase() === "ALL" ? "all" : escapeName(recipients.join(", "))) : "";
                    if (recipients.length > 0) {
                        const slPayload = `#,SL,${systemCode},${timestamp},WRITE,${slSummary},SL,${sanitizedMessage}`;
                        sessionStore.enqueue("SL", slPayload);
                    }
                    if (missing.length > 0) {
                        const missingLabel = formatMissingList(missing);
                        const errorMessage = missing.length === 1 && missing[0].toUpperCase() === "TSIM"
                            ? CREEPY_MESSAGES[Math.floor(Math.random() * CREEPY_MESSAGES.length)]
                            : `Feil: Ukjent${missing.length === 1 ? "" : "e"} mottaker${missing.length === 1 ? "" : "e"} ${missingLabel}`;
                        const errorPayload = `#,SL,${systemCode},${timestamp},WRITE,SL,TSim,${escapeMessage(errorMessage)}`;
                        sessionStore.enqueue("SL", errorPayload);
                    }
                    if (recipients.length === 0 && missing.length === 0) {
                        return res.status(400).type("text/plain").send("No recipients resolved");
                    }
                    return res.type("text/plain").send("OK");
                }
                // Player-port app compatibility: "SL" means the active game's GM user,
                // not the keeper/admin login.
                let resolvedTargetRaw = targetRaw;
                if (targetRaw.toUpperCase() === "SL") {
                    const activeGameName = activeGames.get(loginUsername);
                    const activeGame = activeGameName ? games.get(activeGameName) : null;
                    if (activeGame?.gm) {
                        const liveGameGm = getLiveDisplayName(activeGame.gm, sessionStore);
                        if (liveGameGm) {
                            resolvedTargetRaw = liveGameGm;
                        }
                    }
                }
                // Game GM scoping: if sender is a game GM with active game and TO=ALL, scope to game members
                const gmGameCtx = getActiveGmGame(loginUsername);
                if (gmGameCtx && targetRaw.toUpperCase() === "ALL") {
                    const gameMembers = Object.entries(gmGameCtx.game.players)
                        .filter(([, s]) => s === "accepted")
                        .map(([p]) => p);
                    if (gameMembers.length > 0) {
                        resolvedTargetRaw = gameMembers.join(",");
                    }
                }
                const recipients = resolveRecipients(resolvedTargetRaw, navn, sessionStore);
                const sanitizedSender = escapeName(navn);
                const summary = formatRecipientSummary(recipients);
                const summaryEscaped = escapeName(summary);
                const senderPayload = `#,${sanitizedSender},${systemCode},${timestamp},WRITE,${summaryEscaped},${sanitizedSender},${sanitizedMessage}`;
                maybeRecordTokenSnapshot(tokenSnapshotStore, messageRaw, navn, targetRaw);
                sessionStore.enqueue(navn, senderPayload);
                const missingRecipients = [];
                const broadcast = targetRaw.toUpperCase() === "ALL";
                const targetLabel = broadcast ? "all" : undefined;
                for (const recipient of recipients) {
                    const escapedRecipient = escapeName(recipient);
                    const payloadTarget = targetLabel ?? escapedRecipient;
                    const payload = `#,${escapedRecipient},${systemCode},${timestamp},WRITE,${payloadTarget},${sanitizedSender},${sanitizedMessage}`;
                    if (recipient.toUpperCase() === "SL") {
                        sessionStore.sendTo("SL", payload);
                        continue;
                    }
                    if (!sessionStore.has(recipient)) {
                        missingRecipients.push(recipient);
                        continue;
                    }
                    sessionStore.sendTo(recipient, payload);
                }
                if (missingRecipients.length > 0) {
                    const missingLabel = formatMissingList(missingRecipients);
                    const errorMessage = missingRecipients.length === 1 && missingRecipients[0].toUpperCase() === "TSIM"
                        ? CREEPY_MESSAGES[Math.floor(Math.random() * CREEPY_MESSAGES.length)]
                        : `Feil: Ukjent${missingRecipients.length === 1 ? "" : "e"} mottaker${missingRecipients.length === 1 ? "" : "e"} ${missingLabel}`;
                    const errorPayload = `#,${sanitizedSender},${systemCode},${timestamp},WRITE,${sanitizedSender},TSim,${escapeMessage(errorMessage)}`;
                    sessionStore.enqueue(navn, errorPayload);
                }
                return res.type("text/plain").send("OK");
            }
            case "RND": {
                if (navn.toUpperCase() === "SL") {
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                }
                let activeRngService = rngService;
                let activeEntropyRoll = null;
                let verifiableEntropyResult = null;
                let shakeEntropyProof = null;
                let shakeEntropyRngService = null;
                let claimedShakeEntropy = null;
                const markVerifiableEntropyResult = (result) => {
                    verifiableEntropyResult = result == null ? null : String(result);
                };
                const completeVerifiableEntropy = (result) => {
                    if (!activeEntropyRoll) return;
                    try {
                        activeEntropyRoll.complete(result ?? null);
                    } catch (err) {
                        console.warn("[verifiable-entropy] failed to complete proof:", err?.message || err);
                    }
                    activeEntropyRoll = null;
                };
                const completeShakeEntropy = (result) => {
                    if (!shakeEntropyProof || !verifiableEntropyCoordinator) return;
                    try {
                        verifiableEntropyCoordinator.completeShakeEntropyProof(
                            shakeEntropyProof,
                            result ?? null,
                            Number(shakeEntropyRngService?.bytesConsumed || 0),
                        );
                    } catch (err) {
                        console.warn("[shake-entropy] failed to complete audit proof:", err?.message || err);
                    }
                    shakeEntropyProof = null;
                    shakeEntropyRngService = null;
                };
                try {
                    const isMutantSystem = systemCode === SYSTEM_CODE_LOOKUP.mutant;
                    const isM0System = systemCode === SYSTEM_CODE_LOOKUP.m0;
                    const isYearZeroSystem = isMutantSystem || isM0System || systemCode === SYSTEM_CODE_LOOKUP.fbl || systemCode === SYSTEM_CODE_LOOKUP.alien || systemCode === SYSTEM_CODE_LOOKUP.coriolis || systemCode === SYSTEM_CODE_LOOKUP.tales || systemCode === SYSTEM_CODE_LOOKUP.twilight;
                    const isB5System = systemCode === SYSTEM_CODE_LOOKUP.b5;
                    const isWodSystem = systemCode === SYSTEM_CODE_LOOKUP.wod || systemCode === SYSTEM_CODE_LOOKUP.wodv2;
                    const isLoopSystem = systemCode === SYSTEM_CODE_LOOKUP.loop;
                    const isLabyrinthSystem = systemCode === SYSTEM_CODE_LOOKUP.labyrinth;
                    const isCocSystem = systemCode === SYSTEM_CODE_LOOKUP.coc;
                    const isD66System = systemCode === SYSTEM_CODE_LOOKUP.d66;
                    const is2d20System = systemCode === SYSTEM_CODE_LOOKUP.conan || systemCode === SYSTEM_CODE_LOOKUP.infinity;
                    const isFateSystem = systemCode === SYSTEM_CODE_LOOKUP.fate;
                    const isSsSystem = systemCode === SYSTEM_CODE_LOOKUP.ss;
                    const isGurpsSystem = systemCode === SYSTEM_CODE_LOOKUP.gurps;
                    const isTlSystem = systemCode === SYSTEM_CODE_LOOKUP.tl;
                    const isD6System = systemCode === SYSTEM_CODE_LOOKUP.d6;
                    const isGenereltSystem = systemCode === SYSTEM_CODE_LOOKUP.generelt;
                    const preparationId = String(req.query.generalShakeId || "");
                    const shakeTicket = String(req.query.shakeEntropyTicket || "");
                    const preparation = preparationId && isGenereltSystem
                        ? lookupGeneralShake(preparationId, loginUsername, navn, String(req.query.terning ?? "")) : undefined;
                    if (preparationId && (!preparation || (shakeTicket
                        ? !preparation.prepared || preparation.ticket !== shakeTicket
                        : preparation.prepared))) {
                        return res.status(400).type("text/plain").send("Invalid shake preparation");
                    }
                    const resumed = shakeTicket ? preparation?.prepared : undefined;
                    const defaultSides = getDefaultDiceSides(systemCode);
                    let rawDiceParam = req.query.terning;
                    if (rawDiceParam === "_") {
                        rawDiceParam = "";
                    }
                    let rawDiceExpr = String(rawDiceParam ?? "");
                    if (isM0System && typeof rawDiceParam === "string" && rawDiceExpr.includes("_")) {
                        const idx = rawDiceExpr.lastIndexOf("_");
                        if (idx >= 0 && idx < rawDiceExpr.length - 1) {
                            rawDiceExpr = rawDiceExpr.slice(idx + 1);
                        }
                    }
                    // Handle empty input according to Delphi behavior per system:
                    // - Generelt/D6: Nothing (return OK immediately, no roll)
                    // - GURPS: Roll 3t6
                    // - TL: Roll 1t20
                    // - Mutant: Roll 1t100
                    // - B5: Roll 2t6
                    if (!rawDiceExpr.trim()) {
                        if (isGenereltSystem || isD6System) {
                            // Delphi returns nothing for empty generelt/d6 - just OK, no roll
                            return res.type("text/plain").send("OK");
                        } else if (isB5System) {
                            rawDiceExpr = "2t6";
                        } else if (isGurpsSystem) {
                            rawDiceExpr = "3t6";
                        } else if (isTlSystem) {
                            rawDiceExpr = "1t20";
                        } else if (isMutantSystem) {
                            rawDiceExpr = "1t100";
                        } else {
                            // Other systems: default to 1t{defaultSides}
                            rawDiceExpr = `1t${defaultSides}`;
                        }
                    }
                    const rawSyntaxError = isGenereltSystem ? findGeneralRollSyntaxError(rawDiceExpr) : undefined;
                    if (rawSyntaxError) {
                        return res.status(400).type("text/plain").send(rawSyntaxError);
                    }
                    const b5OriginalInput = rawDiceExpr.trim();
                    let baseInput = rawDiceExpr.trim();
                    let targetNumber;
                    if (baseInput.includes(",") && isB5System) {
                        const parts = baseInput.split(",");
                        const maybeExpr = parts[0]?.trim() ?? "";
                        const maybeTarget = parts[1]?.trim() ?? "";
                        // If maybeTarget is empty (e.g. "12,"), we treat it as no target for now, 
                        // but we still want to use the first part as the expression.
                        // However, if maybeTarget is NOT empty, we try to parse it.
                        if (maybeTarget) {
                            const parsed = evaluateArithmeticExpression(maybeTarget);
                            if (parsed !== undefined) {
                                targetNumber = parsed;
                                baseInput = maybeExpr;
                            }
                        } else {
                            // Handle "12," case where target is implied empty or just ignored
                            baseInput = maybeExpr;
                        }
                    }
                    if (targetNumber === undefined && isB5System) {
                        const targetParam = req.query.target ?? req.query.targetdefault ?? req.query.Target;
                        if (typeof targetParam === "string") {
                            const trimmedTarget = targetParam.trim();
                            if (trimmedTarget && !/^0+$/u.test(trimmedTarget)) {
                                const parsed = evaluateArithmeticExpression(trimmedTarget);
                                if (parsed !== undefined) {
                                    targetNumber = parsed;
                                }
                            }
                        }
                    }
                    if (targetNumber === undefined && isWodSystem) {
                        const targetParam = req.query.target ?? req.query.targetdefault ?? req.query.Target;
                        if (typeof targetParam === "string") {
                            const trimmedTarget = targetParam.trim();
                            if (trimmedTarget) {
                                const parsed = evaluateArithmeticExpression(trimmedTarget);
                                if (parsed !== undefined) {
                                    targetNumber = parsed;
                                }
                            }
                        }
                        if (targetNumber === undefined) {
                            targetNumber = 6;
                        }
                    }
                    // Save original input before normalization for display (Delphi shows "1t" not "1t6")
                    const originalDisplayInput = baseInput;
                    const defaultedExpr = normalizeDefaultDiceExpression(baseInput, defaultSides);
                    let effectiveDiceExpr = defaultedExpr ?? baseInput;

                    const onlyDiceWord = /^([dt])\s*$/i.test(effectiveDiceExpr);
                    const missingSidesMatch = effectiveDiceExpr.match(/^(\d+)?\s*[dt]\s*$/i);
                    const bareNumber = effectiveDiceExpr.match(/^\d+$/);
                    let overrideDisplayExpression;
                    if (onlyDiceWord || missingSidesMatch) {
                        const countDefault = isB5System ? "2" : defaultSides === 100 ? "1" : "1";
                        const count = missingSidesMatch && missingSidesMatch[1] && missingSidesMatch[1].length > 0
                            ? missingSidesMatch[1]
                            : countDefault;
                        const sidesDefault = isB5System ? 6 : defaultSides;
                        effectiveDiceExpr = `${count}t${sidesDefault}`;
                    }
                    else if (bareNumber) {
                        const value = Number(bareNumber[0]);
                        if (isMutantSystem) {
                            effectiveDiceExpr = `-1t100+${value}`;
                            // Preserve original input for display (Delphi shows "10" not "-1t100+10")
                            overrideDisplayExpression = originalDisplayInput;
                        }
                        else if (isB5System) {
                            effectiveDiceExpr = `2t6+${value}`;
                        }
                        // WoD: bare numbers are math only (like Generelt/D6)
                        else if (isGurpsSystem) {
                            // GURPS: roll 3d6 and subtract from skill value (-3t6+skill)
                            effectiveDiceExpr = `-3t6+${value}`;
                            // Preserve original input for display (Delphi shows "10" not "-3t6+10")
                            overrideDisplayExpression = originalDisplayInput;
                        }
                        else if (isTlSystem) {
                            // TL: roll 1d20 and subtract from skill value (-1t20+skill)
                            effectiveDiceExpr = `-1t20+${value}`;
                            // Preserve original input for display (Delphi shows "10" not "-1t20+10")
                            overrideDisplayExpression = originalDisplayInput;
                        }
                        // Generelt/D6: leave as-is (bare number evaluates as math only)
                    }
                    const storedTokenState = tokenLibrary ? tokenLibrary.getState(navn, systemCode) : undefined;
                    const seedTokens = storedTokenState?.tokens;
                    // Preserve bare number display override before token processing
                    const bareNumberDisplayOverride = overrideDisplayExpression;
                    if (resumed) {
                        effectiveDiceExpr = resumed.expanded;
                        overrideDisplayExpression = resumed.display;
                    } else if (tokenService) {
                        const tokenResult = tokenService.process({
                            player: navn,
                            systemCode,
                            expression: effectiveDiceExpr,
                            seedTokens,
                        });
                        if (!tokenResult.shouldRoll) {
                            return res.type("text/plain").send(tokenResult.message ?? "OK");
                        }
                        if (tokenResult.expression) {
                            effectiveDiceExpr = tokenResult.expression.trim();
                        }
                        const expandedSyntaxError = isGenereltSystem ? findGeneralRollSyntaxError(effectiveDiceExpr) : undefined;
                        if (expandedSyntaxError) {
                            return res.status(400).type("text/plain").send(expandedSyntaxError);
                        }
                        // Only use token service display expression if we didn't already set one for bare numbers
                        if (tokenResult.displayExpression && !bareNumberDisplayOverride) {
                            overrideDisplayExpression = tokenResult.displayExpression;
                        }
                        if (tokenResult.tokensChanged && tokenLibrary) {
                            tokenLibrary.setTokens(navn, systemCode, tokenResult.tokens ?? []);
                        }
                    }
                    if (!effectiveDiceExpr.trim()) {
                        effectiveDiceExpr = `1t${defaultSides}`;
                        baseInput = effectiveDiceExpr;
                    }
                    if (isM0System && effectiveDiceExpr.includes("_")) {
                        const idx = effectiveDiceExpr.lastIndexOf("_");
                        if (idx >= 0 && idx < effectiveDiceExpr.length - 1) {
                            effectiveDiceExpr = effectiveDiceExpr.slice(idx + 1);
                            baseInput = effectiveDiceExpr;
                        }
                    }
                    const { expression: parsedExpression, displayExpression: initialDisplayExpression, label: initialLabelInfo, } = extractExpressionParts(effectiveDiceExpr);
                    let diceExpr = parsedExpression || effectiveDiceExpr;
                    if (initialLabelInfo?.kind === "quoted") {
                        diceExpr = stripWrappingParentheses(diceExpr);
                    }
                    diceExpr = stripQuotedTokenCalls(diceExpr);
                    // Prefer originalDisplayInput for display to show what user typed (e.g., "1t" not "1t6")
                    // Only use overrideDisplayExpression when token service explicitly set it
                    let displayExpression = overrideDisplayExpression ?? originalDisplayInput;
                    const labelInfo = initialLabelInfo;
                    const timestamp = formatLegacyTimestamp(new Date());
                    const sanitizedPlayerName = navn.replace(/#/g, "").replace(/\r?\n/g, "");
                    if (!sanitizedPlayerName) {
                        console.log(`[RND] WARNING: empty sanitizedPlayerName! req.query.navn=${JSON.stringify(req.query.navn)}, navn=${JSON.stringify(navn)}`);
                    } else if (ROLL_VERBOSE_LOGS) {
                        console.log(`[RND] sanitizedPlayerName=${JSON.stringify(sanitizedPlayerName)}, system=${systemCode}`);
                    }
                    let mutantOverride;
                    if (isMutantSystem) {
                        const trimmedInput = diceExpr.trim();
                        const onlyDiceWord = /^([dt])\s*$/i.test(trimmedInput);
                        const missingSidesMatch = trimmedInput.match(/^(\d+)?\s*[dt]\s*$/i);
                        const bareNumber = trimmedInput.match(/^\d+$/);
                        if (!trimmedInput || onlyDiceWord || missingSidesMatch) {
                            const count = missingSidesMatch && missingSidesMatch[1] && missingSidesMatch[1].length > 0
                                ? missingSidesMatch[1]
                                : "1";
                            diceExpr = `${count}t100`;
                            effectiveDiceExpr = diceExpr;
                            baseInput = effectiveDiceExpr;
                        }
                        else if (bareNumber) {
                            const value = Number(bareNumber[0]);
                            diceExpr = `-1t100+${value}`;
                            effectiveDiceExpr = diceExpr;
                            baseInput = effectiveDiceExpr;
                        }
                        const mutantDiceMatch = diceExpr.trim().match(/^(\d+)?[dt](\d+)?$/i);
                        if (mutantDiceMatch) {
                            const count = mutantDiceMatch[1] ? Number(mutantDiceMatch[1]) : 1;
                            const sides = mutantDiceMatch[2] ? Number(mutantDiceMatch[2]) : 100;
                            if (Number.isFinite(count) && count > 0 && Number.isFinite(sides) && sides > 0) {
                                const normalizedExpr = `${count}t${sides}`;
                                mutantOverride = { expression: normalizedExpr, count, sides };
                                effectiveDiceExpr = normalizedExpr;
                                displayExpression = displayExpression ?? normalizedExpr;
                                baseInput = normalizedExpr;
                            }
                        }
                    }
                    if (isTlSystem) {
                        const trimmedTl = diceExpr.trim();
                        const onlyDiceWord = /^([dt])\s*$/i.test(trimmedTl);
                        const missingSidesMatch = trimmedTl.match(/^(\d+)?\s*[dt]\s*$/i);
                        if (!trimmedTl || onlyDiceWord || missingSidesMatch) {
                            const count = missingSidesMatch && missingSidesMatch[1] && missingSidesMatch[1].length > 0
                                ? missingSidesMatch[1]
                                : "1";
                            diceExpr = `${count}t20`;
                            effectiveDiceExpr = diceExpr;
                            baseInput = effectiveDiceExpr;
                        }
                    }
                    let gurpsSkillInfo;
                    const isSimpleGurpsDice = isGurpsSystem && /[dt]?\d+/i.test(diceExpr.trim());
                    if (isGurpsSystem) {
                        const trimmedInput = diceExpr.trim();
                        const isNumberOnly = /^-?\d+(?:\.\d+)?$/.test(trimmedInput);
                        const isSkillPattern = /^-3[dt]6/i.test(trimmedInput);
                        const quotedMatch = trimmedInput.match(/^"[^"]*"(.*)$/);
                        let skillExpr;
                        if (quotedMatch && quotedMatch[1]) {
                            skillExpr = quotedMatch[1];
                        }
                        else if (isNumberOnly) {
                            skillExpr = trimmedInput;
                        }
                        else if (isSkillPattern) {
                            skillExpr = trimmedInput;
                        }
                        if (skillExpr) {
                            const evaluated = evaluateArithmeticExpression(skillExpr);
                            if (evaluated !== undefined) {
                                const displayExpr = displayExpression ?? (baseInput || `-3t6+${formatNumber(evaluated)}`);
                                gurpsSkillInfo = { value: evaluated, label: formatNumber(evaluated), letter: "t", displayExpr };
                                diceExpr = `-3t6+${gurpsSkillInfo.label}`;
                            }
                        }
                        if (!gurpsSkillInfo && isSkillPattern) {
                            const parsed = parseGurpsExpression(diceExpr);
                            if (parsed) {
                                const displayExpr = displayExpression ?? (baseInput || parsed.displayExpr);
                                gurpsSkillInfo = { ...parsed, displayExpr };
                                diceExpr = `-3${parsed.letter}6+${parsed.label}`;
                            }
                        }
                        if (!gurpsSkillInfo && !isSkillPattern) {
                            displayExpression = displayExpression ?? baseInput ?? trimmedInput;
                        }
                    }
                    let mutantSkillInfo;
                    if (isMutantSystem) {
                        const trimmedInput = diceExpr.trim();
                        const quotedMatch = trimmedInput.match(/^"[^"]*"(.*)$/);
                        let skillExpr;
                        if (quotedMatch && quotedMatch[1]) {
                            skillExpr = quotedMatch[1];
                        }
                        else if (!/[dt]/i.test(trimmedInput)) {
                            skillExpr = trimmedInput;
                        }
                        if (skillExpr) {
                            const evaluated = evaluateArithmeticExpression(skillExpr);
                            if (evaluated !== undefined) {
                                const displayExpr = displayExpression ?? (baseInput || trimmedInput || `-1t100+${formatNumber(evaluated)}`);
                                mutantSkillInfo = {
                                    value: evaluated,
                                    label: formatNumber(evaluated),
                                    letter: "t",
                                    displayExpr,
                                };
                                diceExpr = `-1t100+${mutantSkillInfo.label}`;
                            }
                        }
                        if (!mutantSkillInfo) {
                            const parsed = parseMutantExpression(diceExpr);
                            if (parsed) {
                                const displayExpr = displayExpression ?? (baseInput || parsed.displayExpr);
                                mutantSkillInfo = { ...parsed, displayExpr };
                                diceExpr = `-1${parsed.letter}100+${parsed.label}`;
                            }
                        }
                    }
                    let tlSkillInfo;
                    if (isTlSystem) {
                        const trimmedInput = diceExpr.trim();
                        const quotedMatch = trimmedInput.match(/^"[^"]*"(.*)$/);
                        let skillExpr;
                        if (quotedMatch && quotedMatch[1]) {
                            skillExpr = quotedMatch[1];
                        }
                        else if (!/[dt]/i.test(trimmedInput)) {
                            skillExpr = trimmedInput;
                        }
                        if (skillExpr) {
                            const evaluated = evaluateArithmeticExpression(skillExpr);
                            if (evaluated !== undefined) {
                                const displayExpr = displayExpression ?? (baseInput || trimmedInput || `-1t20+${formatNumber(evaluated)}`);
                                tlSkillInfo = { value: evaluated, label: formatNumber(evaluated), displayExpr };
                                diceExpr = `-1t20+${tlSkillInfo.label}`;
                            }
                        }
                        if (!tlSkillInfo) {
                            const parsed = parseTlExpression(diceExpr);
                            if (parsed) {
                                const displayExpr = displayExpression ?? (baseInput || parsed.displayExpr);
                                tlSkillInfo = { ...parsed, displayExpr };
                                diceExpr = `-1t20+${parsed.label}`;
                            }
                        }
                    }
                    let loopD66Digits;
                    let loopD66Letter;
                    let loopConstantOffset = 0;
                    let m0D66Digits;
                    let hasM0ColoredDice = false;
                    let ssD66Digits;
                    let ssD66Letter;
                    if (isLoopSystem || isLabyrinthSystem) {
                        loopD66Digits = parseLoopD66Expression(diceExpr);
                        if (!loopD66Digits) {
                            const parsedLoop = parseLoopDiceAndConstant(diceExpr);
                            if (parsedLoop) {
                                const normalizedExpr = `${parsedLoop.count}t6`;
                                loopConstantOffset = parsedLoop.constant;
                                effectiveDiceExpr = normalizedExpr;
                                diceExpr = normalizedExpr;
                                displayExpression = displayExpression ?? baseInput ?? normalizedExpr;
                            }
                        }
                        if (isLabyrinthSystem) {
                            const normalizeExpr = (val) => (val ?? "").toString().replace(/^\(+|\)+$/g, "").trim();
                            const detailCandidates = [
                                parseD66Detail(normalizeExpr(diceExpr)),
                                parseD66Detail(normalizeExpr(rawDiceExpr)),
                                parseD66Detail(normalizeExpr(baseInput)),
                            ].filter(Boolean);
                            let bestDetail;
                            for (const detail of detailCandidates) {
                                if (!bestDetail || detail.digits > bestDetail.digits) {
                                    bestDetail = detail;
                                }
                            }
                            if (bestDetail) {
                                loopD66Digits = bestDetail.digits;
                                loopD66Letter = bestDetail.letter;
                            }
                        }
                    }
                    if (systemCode === SYSTEM_CODE_LOOKUP.ss) {
                        const normalizeExpr = (val) => (val ?? "").toString().replace(/^\(+|\)+$/g, "").trim();
                        const detailCandidates = [
                            parseD66Detail(normalizeExpr(diceExpr)),
                            parseD66Detail(normalizeExpr(rawDiceExpr)),
                            parseD66Detail(normalizeExpr(baseInput)),
                        ].filter(Boolean);
                        let bestDetail;
                        for (const detail of detailCandidates) {
                            if (!bestDetail || detail.digits > bestDetail.digits) {
                                bestDetail = detail;
                            }
                        }
                        if (bestDetail) {
                            ssD66Digits = bestDetail.digits;
                            ssD66Letter = bestDetail.letter;
                        }
                    }
                    if (isM0System) {
                        const normalizeExpr = (val) => (val ?? "").toString().replace(/^\(+|\)+$/g, "").trim();
                        const detailCandidates = [
                            parseD66Detail(normalizeExpr(diceExpr)),
                            parseD66Detail(normalizeExpr(rawDiceExpr)),
                            parseD66Detail(normalizeExpr(baseInput)),
                        ].filter(Boolean);
                        let bestDetail;
                        for (const detail of detailCandidates) {
                            if (!bestDetail || detail.digits > bestDetail.digits) {
                                bestDetail = detail;
                            }
                        }
                        m0D66Digits = bestDetail?.digits;
                        var m0D66Letter = bestDetail?.letter;
                        hasM0ColoredDice = /[eyfgpb]/i.test(rawDiceExpr || baseInput || diceExpr);
                    }
                    const generalProgram = resumed?.run ?? (isGenereltSystem ? compileGeneralArithmetic(effectiveDiceExpr) : undefined);
                    if (preparation && !shakeTicket) {
                        preparation.prepared = { expanded: effectiveDiceExpr, display: overrideDisplayExpression, run: generalProgram };
                        return res.type("text/plain").send("OK");
                    }
                    const shakeEntropyTicket = String(req.query?.shakeEntropyTicket || "").trim();
                    if (shakeEntropyTicket) {
                        claimedShakeEntropy = shakeEntropyService?.claimTicket(shakeEntropyTicket, {
                            username: loginUsername,
                            expression: String(req.query?.terning ?? ""),
                            system: String(req.query?.system ?? ""),
                        });
                        if (!claimedShakeEntropy?.rngService) {
                            throw new Error("SHAKE_ENTROPY_UNAVAILABLE");
                        }
                    }
                    if (verifiableEntropyCoordinator?.enabled) {
                        const preparedEntropy = await verifiableEntropyCoordinator.prepareRoll({
                            player: navn,
                            loginUsername,
                            systemCode,
                            system: system || "generelt",
                            rawDiceExpr,
                            normalizedDiceExpr: diceExpr,
                            displayExpression,
                            query: req.query || {},
                            supplementalEntropy: claimedShakeEntropy ? {
                                seed: claimedShakeEntropy.seed,
                                proof: claimedShakeEntropy.proof,
                            } : undefined,
                        });
                        if (preparedEntropy.rngService) {
                            activeRngService = preparedEntropy.rngService;
                            activeEntropyRoll = preparedEntropy;
                        }
                    }
                    if (claimedShakeEntropy && !activeEntropyRoll) {
                        activeRngService = claimedShakeEntropy.rngService;
                        shakeEntropyRngService = claimedShakeEntropy.rngService;
                        shakeEntropyProof = claimedShakeEntropy.proof;
                    }
                    activeRngService = withRollBudget(activeRngService);
                    if (isM0System && m0D66Digits) {
                        const m0D66 = m0D66Digits;
                        const rollResult = rollLoopD66(m0D66, activeRngService);
                        const label = m0D66Letter ? `${m0D66Letter}${"6".repeat(m0D66)}` : formatD66Label(rawDiceExpr, m0D66);
                        const resolvedDisplayExpression = resolveDisplayExpression(label, label, labelInfo);
                        // D66 is a table roll - use 3-part format to skip Year Zero post-processing
                        const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${sanitizedPlayerName}`;
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (systemCode === SYSTEM_CODE_LOOKUP.ss && ssD66Digits) {
                        const digits = ssD66Digits;
                        const rollResult = rollLoopD66(digits, activeRngService);
                        const letter = ssD66Letter ? ssD66Letter : formatD66Label(rawDiceExpr ?? diceExpr ?? baseInput, digits).startsWith("d") ? "d" : "t";
                        const label = `${letter}${"6".repeat(digits)}`;
                        const resolvedDisplayExpression = resolveDisplayExpression(label, label, labelInfo);
                        // D66 is a table roll - use 3-part format to skip Year Zero post-processing
                        const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${sanitizedPlayerName}`;
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    // M0 simple rolls (no colored dice, no D66) should skip Year Zero bridge and use general path
                    const m0SimpleGeneral = isM0System && !hasM0ColoredDice && !m0D66Digits;
                    if (!m0SimpleGeneral && !gurpsSkillInfo && !mutantSkillInfo && !tlSkillInfo && options.yearZeroBridge && (0, yearZeroBridge_1.isSupportedSystem)(systemCode)) {
                        let yearZeroDisplayExpression = displayExpression;
                        if (isM0System && !m0SimpleGeneral) {
                            yearZeroDisplayExpression = (rawDiceExpr && rawDiceExpr.trim()) || displayExpression || baseInput || diceExpr;
                        }
                        if (isM0System && /[eyfgpb]/i.test(rawDiceExpr || displayExpression || baseInput || diceExpr || "")) {
                            // Let rollYearZero handle colored Year Zero dice (supports negative dice and canonical stripping).
                        }
                        if (systemCode === SYSTEM_CODE_LOOKUP.ss) {
                            const inlineD66 = parseLoopD66Expression(diceExpr) ??
                                parseLoopD66Expression(baseInput) ??
                                parseLoopD66Expression(rawDiceExpr) ??
                                ssD66Digits;
                            if (inlineD66) {
                                const digits = inlineD66;
                                const rollResult = rollLoopD66(digits, activeRngService);
                                const pickLetter = () => {
                                    if (ssD66Letter)
                                        return ssD66Letter;
                                    const sources = [rawDiceExpr, diceExpr, baseInput, displayExpression];
                                    for (const src of sources) {
                                        if (!src)
                                            continue;
                                        const match = src.match(/([dt])[^(]*6{2,}/i);
                                        if (match) {
                                            return (match[1] || "t").toLowerCase() === "t" ? "t" : "d";
                                        }
                                    }
                                    return "t";
                                };
                                const letterDetail = pickLetter();
                                const label = `${letterDetail}${"6".repeat(digits)}`;
                                const resolvedDisplayExpression = resolveDisplayExpression(label, label, labelInfo);
                                const statsValues = rollResult.rolls.join(",");
                                const legacyStats = `6:${statsValues}|${rollResult.rolls.length}t6:${statsValues}`;
                                const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${legacyStats} # ${sanitizedPlayerName}`;
                                const senderUpper = navn.toUpperCase();
                                if (senderUpper === "SL") {
                                    markVerifiableEntropyResult(legacyLine);
                                    queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                    broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                                    return res.type("text/plain").send("OK<BR>0#999");
                                }
                                markVerifiableEntropyResult(legacyLine);
                                queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                                broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                                return res.type("text/plain").send("OK");
                            }
                        }
                        if (isM0System && !m0D66Digits) {
                            const inlineD66 = parseLoopD66Expression(diceExpr) ??
                                parseLoopD66Expression(baseInput) ??
                                parseLoopD66Expression(rawDiceExpr);
                            if (inlineD66) {
                                const rollResult = rollLoopD66(inlineD66, activeRngService);
                                const label = formatD66Label(rawDiceExpr ?? diceExpr ?? baseInput, inlineD66);
                                const resolvedDisplayExpression = resolveDisplayExpression(label, label, labelInfo);
                                const statsValues = rollResult.rolls.join(",");
                                const legacyStats = `6:${statsValues}|${rollResult.rolls.length}t6:${statsValues}`;
                                const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${legacyStats} # ${sanitizedPlayerName}`;
                                const senderUpper = navn.toUpperCase();
                                if (senderUpper === "SL") {
                                    markVerifiableEntropyResult(legacyLine);
                                    queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                    broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                                    return res.type("text/plain").send("OK<BR>0#999");
                                }
                                markVerifiableEntropyResult(legacyLine);
                                queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                                broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                                sessionStore.markRoll(navn);
                                return res.type("text/plain").send("OK");
                            }
                        }
                        if (isLabyrinthSystem) {
                            const inlineD66 = parseLoopD66Expression(diceExpr) ??
                                parseLoopD66Expression(baseInput) ??
                                parseLoopD66Expression(rawDiceExpr) ??
                                loopD66Digits;
                            if (inlineD66) {
                                const digits = inlineD66;
                                const rollResult = rollLoopD66(digits, activeRngService);
                                const pickLetter = () => {
                                    if (loopD66Letter)
                                        return loopD66Letter;
                                    const sources = [rawDiceExpr, diceExpr, baseInput, displayExpression];
                                    for (const src of sources) {
                                        if (!src)
                                            continue;
                                        const match = src.match(/([dt])[^(]*6{2,}/i);
                                        if (match) {
                                            return (match[1] || "t").toLowerCase() === "t" ? "t" : "d";
                                        }
                                    }
                                    return "t";
                                };
                                const letterDetail = pickLetter();
                                const label = `${letterDetail}${"6".repeat(digits)}`;
                                const resolvedDisplayExpression = resolveDisplayExpression(label, label, labelInfo);
                                const statsValues = rollResult.rolls.join(",");
                                const legacyStats = `6:${statsValues}|${rollResult.rolls.length}t6:${statsValues}`;
                                const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${legacyStats} # ${sanitizedPlayerName}`;
                                const senderUpper = navn.toUpperCase();
                                if (senderUpper === "SL") {
                                    markVerifiableEntropyResult(legacyLine);
                                    queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                    broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                                    return res.type("text/plain").send("OK<BR>0#999");
                                }
                                markVerifiableEntropyResult(legacyLine);
                                queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                                broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                                sessionStore.markRoll(navn);
                                return res.type("text/plain").send("OK");
                            }
                        }
                        if (!m0SimpleGeneral || systemCode === SYSTEM_CODE_LOOKUP.labyrinth || systemCode === SYSTEM_CODE_LOOKUP.ss) {
                            const yzExpr = (rawDiceExpr && rawDiceExpr.trim()) || yearZeroDisplayExpression || displayExpression || baseInput || diceExpr;
                            let yearZeroResult;
                            try {
                                yearZeroResult = rollYearZero({
                                    diceExpr: yzExpr,
                                    activeRngService,
                                    systemCode,
                                    timestamp,
                                    sanitizedPlayer: sanitizedPlayerName,
                                    bridge: options.yearZeroBridge,
                                    displayExpression: yzExpr,
                                    rngService: activeRngService,
                                    labelInfo,
                                });
                            }
                            catch (err) {
                                if (err instanceof RollLimitError) throw err;
                                console.error("rollYearZero error", err);
                                return res.status(500).type("text/plain").send("YearZero error");
                            }
                            if (!yearZeroResult.ok) {
                                return res.status(yearZeroResult.status).type("text/plain").send(yearZeroResult.error);
                            }
                            const { legacyLine } = yearZeroResult;
                            const senderUpper = navn.toUpperCase();
                            if (senderUpper === "SL") {
                                markVerifiableEntropyResult(legacyLine);
                                queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                                return res.type("text/plain").send("OK<BR>0#999");
                            }
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                            broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                            return res.type("text/plain").send("OK");
                        }
                    }
                    let effectiveExpr = diceExpr;
                    let constantOffset = 0;
                    let normalizedD6;
                    if (generalProgram) {
                        const arithmetic = generalProgram(activeRngService);
                        const displayResolved = resolveDisplayExpression(effectiveExpr, displayExpression, labelInfo);
                        const statsValues = arithmetic.noteValues.length > 0 ? arithmetic.noteValues.join(",") : "0";
                        const legacyStats = `${arithmetic.representativeSides}:${statsValues}|${arithmetic.noteValues.length}t${arithmetic.representativeSides}:${statsValues}`;
                        // Delphi omits " = total" when breakdown equals total (single value like 0t0=0)
                        // Include trailing space in suffix so there's no trailing space when omitted
                        const totalSuffix = arithmetic.breakdown === String(arithmetic.total) ? "" : ` = ${arithmetic.total} `;
                        const legacyLine = `${systemCode}#${timestamp} -  ${displayResolved}=${arithmetic.breakdown}${totalSuffix}# ${legacyStats} # ${sanitizedPlayerName}`;
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (systemCode === SYSTEM_CODE_LOOKUP.d6) {
                        normalizedD6 = normalizeD6Expression(diceExpr);
                        if (!normalizedD6) {
                            const simpleMatch = diceExpr.replace(/\s+/g, "").match(/^(\d+)[dt](\d*)?([+-]\d+)?$/i);
                            if (simpleMatch) {
                                const count = Number(simpleMatch[1]) || 1;
                                const sides = simpleMatch[2] && simpleMatch[2].length > 0 ? Number(simpleMatch[2]) : 6;
                                const constantRaw = simpleMatch[3] ? Number(simpleMatch[3]) : 0;
                                if (sides === 6 && Number.isFinite(constantRaw)) {
                                    const total = count * 3 + constantRaw;
                                    const normalizedCount = Math.trunc(total / 3);
                                    const remainder = total - normalizedCount * 3;
                                    if (normalizedCount > 0) {
                                        normalizedD6 = { expression: `${normalizedCount}t6${remainder > 0 ? `+${remainder}` : remainder < 0 ? `${remainder}` : ""}`, constant: remainder };
                                    }
                                }
                            }
                        }
                        if (normalizedD6) {
                            effectiveExpr = normalizedD6.expression;
                            constantOffset = normalizedD6.constant;
                            displayExpression = displayExpression || baseInput || normalizedD6.fullExpression;
                        }
                    }
                    let { count, sides } = parseDice(effectiveExpr);
                    if (mutantOverride) {
                        effectiveExpr = mutantOverride.expression;
                        count = mutantOverride.count;
                        sides = mutantOverride.sides;
                    }
                    if (isMutantSystem) {
                        const trimmedMut = effectiveExpr.trim();
                        if (!trimmedMut) {
                            effectiveExpr = "1t100";
                            count = 1;
                            sides = 100;
                        }
                        else if (/[dt]\s*$/i.test(trimmedMut) && !/100/i.test(trimmedMut)) {
                            const leadingCountMatch = trimmedMut.match(/^(\d+)?/);
                            const leadingCount = leadingCountMatch && leadingCountMatch[1] ? Number(leadingCountMatch[1]) : 1;
                            effectiveExpr = `${leadingCount}t100`;
                            count = leadingCount;
                            sides = 100;
                        }
                        else if (/^\d+$/u.test(trimmedMut) && !/t|d/i.test(trimmedMut)) {
                            const skillVal = Number(trimmedMut);
                            effectiveExpr = `-1t100+${skillVal}`;
                            count = 1;
                            sides = 100;
                        }
                    }


                    const isPlainDefaultDice = !isB5System &&
                        !isWodSystem &&
                        !isLoopSystem &&
                        !gurpsSkillInfo &&
                        !mutantSkillInfo &&
                        !tlSkillInfo &&
                        !normalizedD6 &&
                        count > 0 &&
                        sides > 0;
                    if (isLoopSystem && loopD66Digits) {
                        const rollResult = rollLoopD66(loopD66Digits, activeRngService);
                        const loopLabel = formatD66Label(rawDiceExpr ?? diceExpr ?? baseInput, loopD66Digits);
                        const resolvedDisplayExpression = resolveDisplayExpression(loopLabel, loopLabel, labelInfo);
                        const statsValues = rollResult.rolls.join(",");
                        const legacyStats = `6:${statsValues}|${rollResult.rolls.length}t6:${statsValues}`;
                        const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${rollResult.value} # ${legacyStats} # ${sanitizedPlayerName}`;
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }

                    if (isLoopSystem && !loopD66Digits) {
                        try {
                            let cleanedExpr = stripQuotedTokenCalls(effectiveExpr);
                            // Also remove any remaining parentheses (e.g. from the first token's value)
                            cleanedExpr = cleanedExpr.replace(/[()]/g, "");
                            let prevExpr = "";
                            while (cleanedExpr !== prevExpr) {
                                prevExpr = cleanedExpr;
                                cleanedExpr = cleanedExpr
                                    .replace(/\+\+/g, "+")
                                    .replace(/\+-/g, "-")
                                    .replace(/-\+/g, "-")
                                    .replace(/--/g, "+")
                                    .replace(/^\+/g, "")
                                    .replace(/\+$/g, "")
                                    .replace(/-$/g, "");
                            }
                            const multiDice = parseDiceSet(cleanedExpr);
                            let totalCount = 0;
                            if (multiDice && multiDice.length > 0) {
                                for (const d of multiDice) {
                                    totalCount += d.sign * d.count;
                                }
                            } else {
                                const parsed = parseDice(cleanedExpr);
                                totalCount = parsed.count;
                            }

                            // If no dice to roll (pure math expression), skip Loop handler and use general path
                            if (totalCount > 0) {
                                const rollResult = activeRngService.rollDice(totalCount, 6);

                                // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t6")
                                const resolvedDisplayExpression = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);
                                const legacyLine = formatLoopResult(systemCode, timestamp, rollResult.values, 0, sanitizedPlayerName, resolvedDisplayExpression);
                                const senderUpper = navn.toUpperCase();
                                if (senderUpper === "SL") {
                                    markVerifiableEntropyResult(legacyLine);
                                    queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                    broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                                    return res.type("text/plain").send("OK<BR>0#999");
                                }
                                markVerifiableEntropyResult(legacyLine);
                                queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                                queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                                broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                                return res.type("text/plain").send("OK");
                            }
                            // Fall through to general rollArithmeticWithDice path for pure math
                        } catch (err) {
                            if (err instanceof RollLimitError) throw err;
                            console.error("Error in Loop system handler:", err);
                            return res.status(500).type("text/plain").send("Error processing Loop roll");
                        }
                    }

                    if (isWodSystem) {
                        const targetValue = Number.isFinite(targetNumber) ? Math.round(Number(targetNumber)) : 6;
                        if (targetValue < 2 || targetValue > 10) {
                            return res.status(400).type("text/plain").send("Target number must be between 2 and 10 for WoD");
                        }
                        const rollResult = rollWodDice(count, targetValue, systemCode === SYSTEM_CODE_LOOKUP.wod, activeRngService);
                        // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t10")
                        const resolvedDisplayExpression = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);
                        const rollsLabel = rollResult.values.join(",");
                        // WoD: no parentheses around dice values (e.g., "5t=1,2,3,6,7,10 = 2")
                        const breakdown = rollsLabel.length > 0 ? rollsLabel : "0";
                        const statValues = rollsLabel.length > 0 ? rollsLabel : "0";
                        const legacyStats = `${sides}:${statValues}|${rollResult.values.length}t${sides}:${statValues}`;
                        const noteSuffix = rollResult.fumble ? " Fummel!" : "";
                        const legacyLine = `${systemCode}#${timestamp} -  ${resolvedDisplayExpression}=${breakdown} = ${rollResult.successes}${noteSuffix} # ${legacyStats} # ${sanitizedPlayerName}`;
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (isPlainDefaultDice) {
                        const rollResult = activeRngService.rollDice(count, sides);
                        if (systemCode === SYSTEM_CODE_LOOKUP.d6) {
                            rollResult.values.sort((a, b) => a - b);
                        }
                        // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t6")
                        const resolvedDisplayExpression = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);
                        const specialNote = systemCode === SYSTEM_CODE_LOOKUP.d6
                            ? evaluateD6SpecialNote(rollResult.values, sides, activeRngService)
                            : undefined;
                        const legacyLine = formatLegacyDiceResult(systemCode, effectiveExpr, rollResult.values, navn, timestamp, constantOffset, specialNote, resolvedDisplayExpression, labelInfo);
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    // ... (isMutantDiceRoll block skipped) ...
                    // ... (isSimpleGurpsDice block skipped) ...
                    if (normalizedD6) {
                        let rollResult;
                        if (count > 0) {
                            rollResult = activeRngService.rollDice(count, sides);
                        } else if (count < 0) {
                            // Handle negative dice count: roll positive and negate values
                            const positiveRoll = activeRngService.rollDice(Math.abs(count), sides);
                            rollResult = {
                                values: positiveRoll.values.map(v => -v)
                            };
                        } else {
                            // Should not happen with normalizedD6 logic (min 1 or -1), but safe fallback
                            rollResult = { values: [0] };
                        }

                        if (systemCode === SYSTEM_CODE_LOOKUP.d6) {
                            rollResult.values.sort((a, b) => a - b);
                        }
                        // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t6")
                        const resolvedDisplayExpression = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);
                        // Note: evaluateD6SpecialNote might need adjustment for negative values if it expects positive ones.
                        // For now, passing the raw values (which might be negative).
                        const specialNote = evaluateD6SpecialNote(rollResult.values, sides, activeRngService);
                        const legacyLine = formatLegacyDiceResult(systemCode, effectiveExpr, rollResult.values, navn, timestamp, constantOffset, specialNote, resolvedDisplayExpression, labelInfo);
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (tlSkillInfo) {
                        const rollResult = activeRngService.rollDice(1, 20);
                        const note = evaluateTlSpecialNote(rollResult.values[0], tlSkillInfo.value);
                        const legacyLine = formatTlSimpleResult({
                            systemCode,
                            timestamp,
                            value: rollResult.values[0],
                            skillValue: tlSkillInfo.value,
                            skillLabel: tlSkillInfo.label,
                            player: sanitizedPlayerName,
                            note,
                            displayExpr: tlSkillInfo.displayExpr,
                        });
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (mutantSkillInfo) {
                        const rollResult = activeRngService.rollDice(1, 100);
                        const note = evaluateMutantSpecialNote(rollResult.values[0], mutantSkillInfo.value);
                        const legacyLine = formatMutantSimpleResult({
                            systemCode,
                            timestamp,
                            value: rollResult.values[0],
                            skillValue: mutantSkillInfo.value,
                            skillLabel: mutantSkillInfo.label,
                            diceLetter: mutantSkillInfo.letter,
                            player: sanitizedPlayerName,
                            note,
                            displayExpr: mutantSkillInfo.displayExpr,
                        });
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    if (gurpsSkillInfo) {
                        const rollResult = activeRngService.rollDice(3, 6);
                        const note = evaluateGurpsSpecialNote(rollResult.values.reduce((sum, value) => sum + value, 0), gurpsSkillInfo.value);
                        const legacyLine = formatGurpsSimpleResult({
                            systemCode,
                            timestamp,
                            values: rollResult.values,
                            skillValue: gurpsSkillInfo.value,
                            skillLabel: gurpsSkillInfo.label,
                            diceLetter: gurpsSkillInfo.letter,
                            player: sanitizedPlayerName,
                            note,
                            displayExpr: gurpsSkillInfo.displayExpr,
                        });
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }
                    const resolvedManual = rollArithmeticWithDice(effectiveExpr, activeRngService);
                    const multiDice = resolvedManual ? undefined : parseDiceSet(effectiveExpr);
                    let rollValues = [];
                    let representativeSides = sides;
                    let noteValues = [];
                    let customBreakdown;
                    let customTotal;
                    if (resolvedManual) {
                        rollValues = resolvedManual.rolledValues;
                        noteValues = resolvedManual.noteValues;
                        representativeSides = Math.max(resolvedManual.representativeSides, sides);
                        customBreakdown = resolvedManual.breakdown;
                        customTotal = resolvedManual.total;
                        if (constantOffset !== 0) {
                            customBreakdown =
                                constantOffset > 0 ? `${customBreakdown}+${constantOffset}` : `${customBreakdown}${constantOffset}`;
                            customTotal += constantOffset;
                            constantOffset = 0;
                        }
                    }
                    else if (multiDice) {
                        checkRollCount(multiDice.reduce((sum, term) => sum + term.count, 0));
                        let maxSides = 0;
                        for (const term of multiDice) {
                            const result = activeRngService.rollDice(term.count, term.sides);
                            rollValues.push(...result.values.map((value) => term.sign * value));
                            noteValues.push(...result.values);
                            if (term.sides > maxSides) {
                                maxSides = term.sides;
                            }
                        }
                        if (maxSides > 0) {
                            representativeSides = maxSides;
                        }
                    }
                    else {
                        if (count > 0) {
                            const result = activeRngService.rollDice(count, sides);
                            rollValues = result.values;
                            noteValues = result.values;
                        } else {
                            rollValues = [0];
                            noteValues = [0];
                        }
                    }
                    // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t6")
                    const resolvedDisplayExpression = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);



                    if (isB5System && noteValues.length >= 2) {

                        const d1 = noteValues[0];
                        const d2 = noteValues[1];
                        const val1 = -d1;
                        const val2 = d2;
                        const abs1 = Math.abs(val1);
                        const abs2 = Math.abs(val2);
                        let b5Result = 0;
                        if (abs1 !== abs2) {
                            b5Result = abs1 < abs2 ? val1 : val2;
                        }

                        let totalSum = 0;
                        if (customTotal !== undefined) {
                            totalSum = customTotal;
                        } else {
                            const diceSum = rollValues.reduce((a, b) => a + b, 0);
                            totalSum = diceSum + constantOffset;
                        }

                        const diceSum = noteValues.reduce((a, b) => a + b, 0);
                        const modifier = totalSum - diceSum;

                        const b5Total = b5Result + modifier;

                        let specialMsg = "";
                        if (d1 === 1 && d2 === 1) specialMsg = " Snake eyes!";
                        if (d1 === 6 && d2 === 6) specialMsg = " Box cars!";

                        let outcomeLabel = "";
                        if (targetNumber !== undefined && Number.isFinite(targetNumber)) {
                            const diff = b5Total - targetNumber;
                            if (diff >= 5) outcomeLabel = " (Significant Success)";
                            else if (diff >= 0) outcomeLabel = " (Normal Success)";
                            else if (diff <= -5) outcomeLabel = " (Significant Failure)";
                            else outcomeLabel = " (Normal Failure)";
                        }

                        let finalDisplay = resolvedDisplayExpression;
                        if (b5OriginalInput && b5OriginalInput.includes(",")) {
                            finalDisplay = b5OriginalInput;
                        } else if (targetNumber !== undefined) {
                            finalDisplay = `${b5OriginalInput || resolvedDisplayExpression},${targetNumber}`;
                        }

                        const b5Breakdown = `(-${d1} +${d2})`;
                        const b5BreakdownWithOffset = modifier !== 0 ? `${b5Breakdown}${modifier > 0 ? `+${modifier}` : modifier}` : b5Breakdown;

                        // Vanlig (normal) shows regular dice sum: (d1+d2) plus any modifier
                        const vanligTotal = diceSum + modifier;
                        const vanligBreakdown = modifier !== 0
                            ? `(${d1}+${d2})${modifier > 0 ? `+${modifier}` : modifier}`
                            : `(${d1}+${d2})`;

                        const statsValues = noteValues.length > 0 ? noteValues.join(",") : "0";
                        const legacyStats = `${representativeSides}:${statsValues}|${noteValues.length}t${representativeSides}:${statsValues}`;

                        const legacyLine = `${systemCode}#${timestamp} -  ${finalDisplay}=${b5BreakdownWithOffset} = ${b5Total}${specialMsg}${outcomeLabel} Vanlig:${vanligBreakdown} = ${vanligTotal} # ${legacyStats} # ${sanitizedPlayerName}`;

                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }

                    // If we have a full arithmetic breakdown, emit it directly to preserve signs/offsets (e.g., -3t6+10)

                    if (resolvedManual && customBreakdown !== undefined && customTotal !== undefined) {
                        const statsValues = noteValues.length > 0 ? noteValues.join(",") : "0";
                        const legacyStats = `${representativeSides}:${statsValues}|${noteValues.length}t${representativeSides}:${statsValues}`;
                        // Use originalDisplayInput directly to preserve user input (e.g., "1t" not "1t6")
                        const displayForArithmetic = resolveDisplayExpression(effectiveExpr, originalDisplayInput, labelInfo);
                        // Delphi omits " = total" when breakdown equals total (single value like 0t0=0)
                        const totalSuffix = customBreakdown === String(customTotal) ? "" : ` = ${customTotal}`;
                        let legacyLine = `${systemCode}#${timestamp} -  ${displayForArithmetic}=${customBreakdown}${totalSuffix} # ${legacyStats} # ${sanitizedPlayerName}`;


                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }

                    if (systemCode === SYSTEM_CODE_LOOKUP.loop) {
                        const legacyLine = formatLoopResult(systemCode, timestamp, rollValues, 0, sanitizedPlayerName, resolvedDisplayExpression);
                        const senderUpper = navn.toUpperCase();
                        if (senderUpper === "SL") {
                            markVerifiableEntropyResult(legacyLine);
                            queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                            broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                            return res.type("text/plain").send("OK<BR>0#999");
                        }
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                        broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                        gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                        return res.type("text/plain").send("OK");
                    }

                    // Fallback for generic/legacy
                    const legacyLine = formatLegacyDiceResult(systemCode, effectiveExpr, rollValues, navn, timestamp, constantOffset, undefined, resolvedDisplayExpression, labelInfo);
                    const senderUpper = navn.toUpperCase();
                    if (senderUpper === "SL") {
                        markVerifiableEntropyResult(legacyLine);
                        queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                        broadcastPayload(sessionStore, "SL", legacyLine, ["SL"]);
                        return res.type("text/plain").send("OK<BR>0#999");
                    }
                    markVerifiableEntropyResult(legacyLine);
                    queueRollResultForSender(sessionStore, loginUsername, navn, legacyLine);
                    queueRollResultForKeeper(sessionStore, loginUsername, legacyLine);
                    broadcastPayload(sessionStore, navn, legacyLine, [navn, "SL"]);
                    gameBroadcastPayload(sessionStore, loginUsername, navn, legacyLine);
                    return res.type("text/plain").send("OK");

                } catch (error) {
                    if (error instanceof RollLimitError || error instanceof RollExpressionError) return res.status(400).type("text/plain").send(error.message);
                    console.error("Error in RND:", error);
                    const timestamp = formatLegacyTimestamp(new Date());
                    const playerName = String(req.query.navn ?? "Unknown").replace(/#/g, "").replace(/\r?\n/g, "");
                    const systemParam = String(req.query.system ?? "generelt");
                    const errorMessage = (error as Error).message;

                    // Check if this is an entropy-related error
                    const isEntropyError = errorMessage.startsWith("ENTROPY_PAUSED:")
                        || errorMessage.startsWith("NO_ENTROPY:")
                        || errorMessage.startsWith("NO_VERIFIABLE_ENTROPY:");

                    let playerMsg: string;
                    let slMsg: string;

                    if (isEntropyError) {
                        // Friendly message for player
                        playerMsg = `TERNINGKAST BLOKKERT - Entropi-kilden har for lav kvalitet. Vent til SL fikser det.`;
                        // Informative message for SL - show who tried
                        slMsg = `[${playerName}] BLOKKERT - Forsøkte terningkast mens entropi-kvalitet var for lav.`;
                    } else {
                        // Generic error
                        playerMsg = `FEIL: ${errorMessage}`;
                        slMsg = `[${playerName}] FEIL: ${errorMessage}`;
                    }

                    // Use dice result format: system#timestamp -  message # stats # playername
                    const playerLine = `${systemParam}#${timestamp} -  ${playerMsg} # 0:0|0t0:0 # ${playerName}`;
                    sessionStore.enqueue(playerName, playerLine);

                    if (playerName.toUpperCase() !== "SL") {
                        // SL gets message with player name included in the message itself
                        const slLine = `${systemParam}#${timestamp} -  ${slMsg} # 0:0|0t0:0 # ${playerName}`;
                        sessionStore.sendTo("SL", slLine);
                    }
                    return res.type("text/plain").send("OK");
                } finally {
                    completeShakeEntropy(verifiableEntropyResult);
                    completeVerifiableEntropy(verifiableEntropyResult);
                }
            }

            case "C": {
                const par = String(req.query.par ?? "").toUpperCase();
                const deckName = String(req.query.name ?? "").trim();
                const cardParam = String(req.query.card ?? "").trim();
                const minParam = String(req.query.min ?? "").trim();
                const maxParam = String(req.query.max ?? "").trim();
                if (!par) {
                    return res.status(400).type("text/plain").send("Missing par");
                }
                const timestamp = formatLegacyTimestamp(new Date());
                try {
                    if (par === "C") {
                        if (navn.toUpperCase() !== "SL") {
                            return res.status(403).type("text/plain").send("Only SL may create decks");
                        }
                        if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                            return;
                        }
                        if (!deckName) {
                            return res.status(400).type("text/plain").send("Missing name");
                        }
                        const min = minParam ? parseInteger(minParam, 1) : 1;
                        const max = maxParam ? parseInteger(maxParam, min) : min;
                        if (max < min) {
                            return res.status(400).type("text/plain").send("max must be greater than or equal to min");
                        }
                        cardService.createDeck(deckName, min, max);
                        const payload = `#,SL,${systemCode},${timestamp},CARDS,CREATE,SL,${deckName},${min},${max}`;
                        sessionStore.enqueue("SL", payload);
                        return res.type("text/plain").send("OK");
                    }
                    if (par === "G") {
                        if (!deckName) {
                            return res.status(400).type("text/plain").send("Missing name");
                        }
                        const requestedRaw = cardParam || "1";
                        let requested = parseInteger(requestedRaw, 1);
                        if (requested < 1) {
                            requested = 1;
                        }
                        let available = cardService.cntPulled(deckName);
                        if (available < 0) {
                            throw new Error(`Deck '${deckName}' not found`);
                        }
                        let pulls = Math.min(requested, available, 100);
                        const pid = sessionStore.getPid(navn);
                        const drawn = [];
                        const minValue = cardService.getMin(deckName);
                        while (pulls > 0 && available > 0) {
                            const offset = rngService.sliceRnd(0, available - 1);
                            const card = cardService.pull(deckName, offset, pid);
                            if (card >= minValue) {
                                drawn.push(card);
                            }
                            pulls -= 1;
                            available -= 1;
                        }
                        const payload = `#,${navn},${systemCode},${timestamp},CARDS,PULL,${navn},${deckName},${requestedRaw},${drawn.join(",")}`;
                        sessionStore.enqueue(navn, payload);
                        sessionStore.sendTo("SL", payload);
                        return res.type("text/plain").send("OK");
                    }
                    if (par === "P") {
                        if (!deckName) {
                            return res.status(400).type("text/plain").send("Missing name");
                        }
                        const cardsRaw = cardParam || "1";
                        const cardNumbers = splitCardNumbers(cardsRaw);
                        if (cardNumbers.length === 0) {
                            return res.status(400).type("text/plain").send("No cards provided");
                        }
                        const pid = sessionStore.getPid(navn);
                        const minValue = cardService.getMin(deckName);
                        const deckState = cardService.list(deckName);
                        for (const cardNumber of cardNumbers) {
                            const localIndex = cardNumber - minValue;
                            if (localIndex < 0 || localIndex >= deckState.length) {
                                continue;
                            }
                            if (deckState[localIndex] === pid) {
                                cardService.push(deckName, cardNumber);
                                deckState[localIndex] = -1;
                            }
                        }
                        const payload = `#,${navn},${systemCode},${timestamp},CARDS,PUSH,${navn},${deckName},${cardsRaw}`;
                        sessionStore.enqueue(navn, payload);
                        sessionStore.sendTo("SL", payload);
                        return res.type("text/plain").send("OK");
                    }
                    if (par === "L") {
                        if (deckName) {
                            const deckState = cardService.list(deckName);
                            const minValue = cardService.getMin(deckName);
                            const rows = [String(minValue)];
                            for (const pid of deckState) {
                                rows.push(pid === -1 ? "" : sessionStore.getNameByPid(pid) ?? "");
                            }
                            return res.type("text/plain").send(rows.join("<BR>"));
                        }
                        const decks = cardService.list();
                        return res.type("text/plain").send(decks.join("<BR>"));
                    }
                    if (par === "S") {
                        if (navn.toUpperCase() !== "SL") {
                            return res.status(403).type("text/plain").send("Only SL may switch cards");
                        }
                        if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                            return;
                        }
                        if (!deckName || !minParam || !maxParam) {
                            return res.status(400).type("text/plain").send("Missing name/min/max");
                        }
                        const cardA = parseInteger(minParam, Number.NaN);
                        const cardB = parseInteger(maxParam, Number.NaN);
                        if (!Number.isFinite(cardA) || !Number.isFinite(cardB)) {
                            return res.status(400).type("text/plain").send("Invalid card numbers");
                        }
                        cardService.switch(deckName, cardA, cardB);
                        const payload = `#,SL,${systemCode},${timestamp},CARDS,SWITCH,SL,${deckName},${cardA},${cardB}`;
                        sessionStore.enqueue("SL", payload);
                        const deckState = cardService.list(deckName);
                        const minValue = cardService.getMin(deckName);
                        const notify = new Set();
                        const collectOwner = (card) => {
                            const localIndex = card - minValue;
                            if (localIndex < 0 || localIndex >= deckState.length)
                                return;
                            const pid = deckState[localIndex];
                            if (pid < 0)
                                return;
                            const owner = sessionStore.getNameByPid(pid);
                            if (!owner || owner.toUpperCase() === "SL")
                                return;
                            notify.add(owner);
                        };
                        collectOwner(cardA);
                        collectOwner(cardB);
                        notify.forEach((target) => {
                            sessionStore.sendTo(target, payload);
                        });
                        return res.type("text/plain").send("OK");
                    }
                    return res.status(400).type("text/plain").send(`Unsupported par=${par}`);
                }
                catch (error) {
                    return res.status(400).type("text/plain").send(error.message);
                }
            }

            case "FP": {
                if (system !== "b5") {
                    return res.status(400).type("text/plain").send("Fortune points require system=b5");
                }
                const fpCommand = String(req.query.FPkom ?? req.query.fpkom ?? "").toLowerCase();
                if (!fpCommand) {
                    return res.status(400).type("text/plain").send("Missing FPkom");
                }
                const timestamp = formatLegacyTimestamp(new Date());
                if (fpCommand === "get") {
                    // Only return the full user list on the GM port (defaultGmName is set).
                    // On the player port, SL gets their own FP value like any other player.
                    if (navn.toUpperCase() === "SL" && options.defaultGmName) {
                        if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                            return;
                        }
                        const names = new Set();
                        for (const session of sessionStore.enumerate()) {
                            if (session.id && session.id.toUpperCase() !== "SL") {
                                names.add(session.id);
                            }
                        }
                        for (const [name] of fortuneStore.entries()) {
                            if (name && name.toUpperCase() !== "SL") {
                                names.add(name);
                            }
                        }
                        const ordered = Array.from(names).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
                        const nameBlock = ordered.join("<BR>");
                        const valueBlock = ordered.map((name) => fortuneStore.get(name).toString()).join("<BR>");
                        return res.type("text/plain").send(`${nameBlock}<BR>${valueBlock}<BR>`);
                    }
                    return res.type("text/plain").send(String(fortuneStore.get(navn)));
                }
                if (fpCommand === "use") {
                    const typeRaw = String(req.query.FPtype ?? req.query.fptype ?? "").trim();
                    if (!typeRaw) {
                        return res.status(400).type("text/plain").send("Missing FPtype");
                    }
                    const typeCode = typeRaw[0];
                    const rule = FORTUNE_RULES[typeCode];
                    if (!rule) {
                        return res.status(400).type("text/plain").send("Unknown FPtype");
                    }
                    const before = fortuneStore.get(navn);
                    if (before < rule.min) {
                        return res.status(400).type("text/plain").send("Not enough fortune points");
                    }
                    const after = Math.max(0, rule.next(before));
                    fortuneStore.set(navn, after);
                    const payload = `#,${navn},${systemCode},${timestamp},FP_use,${typeCode},${rule.delta},${before},${after}`;
                    sessionStore.enqueue(navn, payload);
                    sessionStore.sendTo("SL", payload);
                    return res.type("text/plain").send("OK");
                }
                if (fpCommand === "sett") {
                    if (navn.toUpperCase() !== "SL") {
                        return res.status(403).type("text/plain").send("Only SL may set fortune points");
                    }
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                    const target = String(req.query.FPtype2 ?? req.query.target ?? "").trim();
                    if (!target) {
                        return res.status(400).type("text/plain").send("Missing FPtype2");
                    }
                    const valueRaw = String(req.query.FPtype ?? req.query.value ?? "").trim();
                    if (!valueRaw) {
                        return res.status(400).type("text/plain").send("Missing FPtype");
                    }
                    const nextValue = Math.max(0, parseInteger(valueRaw, 0));
                    const previous = fortuneStore.get(target);
                    fortuneStore.set(target, nextValue);
                    const payload = `#,${target},${systemCode},${timestamp},FP_sett,${nextValue},${previous},${nextValue}`;
                    sessionStore.sendTo(target, payload);
                    sessionStore.enqueue("SL", payload);
                    return res.type("text/plain").send("OK");
                }
                if (fpCommand === "add" || fpCommand === "sub") {
                    if (navn.toUpperCase() !== "SL") {
                        return res.status(403).type("text/plain").send("Only SL may modify fortune points");
                    }
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                    const target = String(req.query.FPtype2 ?? req.query.target ?? "").trim();
                    if (!target) {
                        return res.status(400).type("text/plain").send("Missing FPtype2");
                    }
                    const valueRaw = String(req.query.FPtype ?? req.query.value ?? "").trim();
                    if (!valueRaw) {
                        return res.status(400).type("text/plain").send("Missing FPtype");
                    }
                    const amount = Math.max(0, parseInteger(valueRaw, 0));
                    const previous = fortuneStore.get(target);
                    const delta = fpCommand === "add" ? amount : -amount;
                    const nextValue = fortuneStore.adjust(target, delta);
                    const payload = `#,${target},${systemCode},${timestamp},FP_sett,${nextValue},${previous},${nextValue}`;
                    sessionStore.sendTo(target, payload);
                    sessionStore.enqueue("SL", payload);
                    return res.type("text/plain").send("OK");
                }
                return res.status(400).type("text/plain").send(`Unsupported FPkom=${fpCommand}`);
            }

            case "ENTROPY": {
                // Audio entropy control
                // Players can access: status, meter, meter stop
                // SL only: start, stop, devices, volume, noise, resetavg, qualitygate
                const audioEntropy = options.audioEntropyService;
                const action = String(req.query.action ?? "status").toLowerCase();
                const isSL = navn.toUpperCase() === "SL";
                const playerAllowedActions = ["status", "statusjson", "meter", "meter stop", "meterstop"];

                // Check if action requires SL privileges
                if (!isSL && !playerAllowedActions.includes(action)) {
                    return res.status(403).type("text/plain").send("Only SL may control entropy source");
                }
                // SL actions require password
                if (isSL && !playerAllowedActions.includes(action)) {
                    if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                        return;
                    }
                }
                const timestamp = formatLegacyTimestamp(new Date());

                if (!audioEntropy) {
                    if (action === "statusjson") {
                        return res.json({ available: false, running: false });
                    }
                    if (action === "devicesjson") {
                        return res.json([]);
                    }
                    const msg = `${timestamp} - Audio entropy service not available`;
                    sessionStore.enqueue("SL", msg);
                    return res.type("text/plain").send(msg);
                }

                const deviceParam = req.query.device;
                const deviceId = deviceParam !== undefined ? Number(deviceParam) : undefined;

                switch (action) {
                    case "start": {
                        console.log("[router] Calling audioEntropy.start()...");
                        const success = await audioEntropy.start(deviceId);
                        console.log(`[router] audioEntropy.start() completed, success=${success}`);
                        const status = audioEntropy.getStatus();
                        const msg = success
                            ? `${timestamp} - Audio entropy STARTED on ${status.deviceName}`
                            : `${timestamp} - Audio entropy FAILED: ${status.errorMessage}`;
                        sessionStore.enqueue("SL", msg);

                        // Enable quality gate with alert callback
                        if (success) {
                            console.log("[router] Enabling quality gate...");
                            audioEntropy.enableQualityGate((paused: boolean, reason: string) => {
                                const alertTime = formatLegacyTimestamp(new Date());
                                sessionStore.enqueue("SL", formatEntropyQualityGateAlert(alertTime, paused, reason, true));
                            });
                        }
                        return res.type("text/plain").send(success ? "OK" : "FAILED");
                    }
                    case "stop": {
                        // Also stop meter and quality gate if running
                        if (audioEntropy.isMeterActive()) {
                            audioEntropy.stopMeter();
                            sessionStore.setMeterDisplay("SL", null);
                        }
                        if (audioEntropy.isQualityGateEnabled()) {
                            audioEntropy.disableQualityGate();
                        }
                        await audioEntropy.stop();
                        const msg = `${timestamp} - Audio entropy STOPPED`;
                        sessionStore.enqueue("SL", msg);
                        return res.type("text/plain").send("OK");
                    }
                    case "devices": {
                        import("../services/audioEntropyService").then(async ({ AudioEntropyService }) => {
                            const devices = await AudioEntropyService.listDevices();
                            const lines: string[] = [];
                            lines.push(`<b>Available Audio Input Devices:</b>`);
                            if (devices.length === 0) {
                                lines.push("No audio input devices found");
                            } else {
                                for (const d of devices) {
                                    // Escape device name to handle special chars, but not the HTML tags
                                    const safeName = d.name.replace(/,/g, " ").replace(/#/g, " ").replace(/</g, "(").replace(/>/g, ")");
                                    lines.push(`<b>[${d.id}]</b> ${safeName} (${d.channels} ch)`);
                                }
                            }
                            // Format as WRITE message so client parses it correctly
                            // Use \l for < so HTML tags survive the escape/unescape cycle
                            const msgContent = lines.join("\\lBR>").replace(/</g, "\\l");
                            const payload = `#,SL,0,${timestamp},WRITE,SL,TSim,${msgContent}`;
                            sessionStore.enqueue("SL", payload);
                        });
                        return res.type("text/plain").send("OK");
                    }
                    case "volume": {
                        const status = audioEntropy.getStatus();
                        if (!status.running) {
                            const msg = `${timestamp} - Volume: Audio entropy not running`;
                            sessionStore.enqueue("SL", msg);
                            return res.type("text/plain").send("OK");
                        }
                        // Check if noise flag is set (type=noise or type=both)
                        const typeParam = String(req.query.type ?? "volume").toLowerCase();
                        let msg: string;
                        if (typeParam === "noise") {
                            msg = `${timestamp} - Noise: ${status.noisePercent}%`;
                        } else if (typeParam === "both" || typeParam === "all") {
                            msg = `${timestamp} - Volume: ${status.volumePercent}% (avg: ${status.volumeAverage}%), Noise: ${status.noisePercent}%`;
                        } else {
                            msg = `${timestamp} - Volume: ${status.volumePercent}% (avg: ${status.volumeAverage}%)`;
                        }
                        sessionStore.enqueue("SL", msg);
                        return res.type("text/plain").send("OK");
                    }
                    case "noise": {
                        const status = audioEntropy.getStatus();
                        if (!status.running) {
                            const msg = `${timestamp} - Noise: Audio entropy not running`;
                            sessionStore.enqueue("SL", msg);
                            return res.type("text/plain").send("OK");
                        }
                        const msg = `${timestamp} - Noise: ${status.noisePercent}%`;
                        sessionStore.enqueue("SL", msg);
                        return res.type("text/plain").send("OK");
                    }
                    case "resetavg": {
                        audioEntropy.resetVolumeAverage();
                        const msg = `${timestamp} - Volume average reset`;
                        sessionStore.enqueue("SL", msg);
                        return res.type("text/plain").send("OK");
                    }
                    case "meter": {
                        // Start real-time volume meter for requesting user
                        if (!audioEntropy.getStatus().running) {
                            const msg = `${timestamp} - Meter: Audio entropy not running.`;
                            sessionStore.enqueue(navn, msg);
                            return res.type("text/plain").send("OK");
                        }
                        // Check if this user already has meter active
                        if (sessionStore.getMeterDisplay(navn)) {
                            const msg = `${timestamp} - Meter already active. Use 'entropy meter stop' to stop.`;
                            sessionStore.enqueue(navn, msg);
                            return res.type("text/plain").send("OK");
                        }

                        // Helper to create meter display line with two bars (VOL + NOISE)
                        const createMeterLine = (volume: number, noise: number, isGreenZone: boolean): string => {
                            const volBarLen = Math.round(volume / 4);  // 25 char bar
                            const noiseBarLen = Math.round(noise / 4); // 25 char bar
                            const volBar = "#".repeat(volBarLen) + "-".repeat(25 - volBarLen);
                            const noiseBar = "#".repeat(noiseBarLen) + "-".repeat(25 - noiseBarLen);

                            // Volume color follows the legacy red-zone semantics so
                            // dice blocking and meter color mean the same thing.
                            let volColor: string;
                            if (volume < 50 || volume > 90) {
                                volColor = "red";
                            } else {
                                volColor = "green";  // 50-90% acceptable range
                            }

                            // Noise color: <50% red, 50-80% yellow, 80%+ green
                            let noiseColor: string;
                            if (noise < 50) {
                                noiseColor = "red";
                            } else if (noise < 80) {
                                noiseColor = "#CC9900"; // yellow/orange
                            } else {
                                noiseColor = "green";  // 80%+ is good
                            }

                            const status = isGreenZone ? "OK" : "!!";
                            return `<tt><font color="${volColor}">VOL [${volBar}] ${volume.toString().padStart(3)}%</font> <font color="${noiseColor}">NOISE [${noiseBar}] ${noise.toString().padStart(3)}%</font> ${status}</tt>`;
                        };

                        // Set initial display immediately with current values
                        const initialStatus = audioEntropy.getStatus();
                        sessionStore.setMeterDisplay(navn, createMeterLine(initialStatus.volumePercent, initialStatus.noisePercent, false));

                        // Start meter callback if not already running (shared across all users)
                        if (!audioEntropy.isMeterActive()) {
                            let lastSent = Date.now();
                            audioEntropy.startMeter((volume: number, noise: number, isGreenZone: boolean) => {
                                const now = Date.now();
                                // Throttle updates to ~4 per second
                                if (now - lastSent < 250) return;
                                lastSent = now;
                                // Update all users who have meter display active
                                const meterLine = createMeterLine(volume, noise, isGreenZone);
                                for (const session of sessionStore.enumerate()) {
                                    if (sessionStore.getMeterDisplay(session.id)) {
                                        sessionStore.setMeterDisplay(session.id, meterLine);
                                    }
                                }
                            });
                        }
                        return res.type("text/plain").send("OK");
                    }
                    case "meter stop":
                    case "meterstop": {
                        // Stop meter for requesting user
                        sessionStore.setMeterDisplay(navn, null);
                        // If no users have meter active, stop the callback
                        let anyMeterActive = false;
                        for (const session of sessionStore.enumerate()) {
                            if (sessionStore.getMeterDisplay(session.id)) {
                                anyMeterActive = true;
                                break;
                            }
                        }
                        if (!anyMeterActive) {
                            audioEntropy.stopMeter();
                        }
                        return res.type("text/plain").send("OK");
                    }
                    case "statusjson": {
                        // Return entropy status as JSON (for lobby GUI polling)
                        const sjStatus = audioEntropy.getStatus();
                        return res.json({
                            running: sjStatus.running,
                            captureStalled: sjStatus.captureStalled,
                            lastBufferAt: sjStatus.lastBufferAt,
                            sampleAgeMs: sjStatus.sampleAgeMs,
                            desiredRunning: sjStatus.desiredRunning,
                            configuredDeviceId: sjStatus.configuredDeviceId,
                            deviceName: sjStatus.deviceName,
                            sampleRate: sjStatus.sampleRate,
                            bytesExtracted: sjStatus.bytesExtracted,
                            bufferLevel: sjStatus.bufferLevel,
                            volumePercent: sjStatus.volumePercent,
                            volumeAverage: sjStatus.volumeAverage,
                            noisePercent: sjStatus.noisePercent,
                            qualityGateEnabled: sjStatus.qualityGateEnabled,
                            qualityPaused: sjStatus.qualityPaused,
                            cryptoFallbackAllowed: isTsimPrimaryCryptoFallbackAllowed(),
                            errorMessage: sjStatus.errorMessage,
                            meterActive: audioEntropy.isMeterActive(),
                        });
                    }
                    case "devicesjson": {
                        // Return device list as JSON (for lobby GUI)
                        import("../services/audioEntropyService").then(async ({ AudioEntropyService }) => {
                            const devices = await AudioEntropyService.listDevices();
                            res.json(devices);
                        }).catch((err: Error) => {
                            res.json([]);
                        });
                        return;
                    }
                    case "status":
                    default: {
                        const status = audioEntropy.getStatus();
                        const qualityStatus = status.qualityGateEnabled
                            ? (status.qualityPaused
                                ? (isTsimPrimaryCryptoFallbackAllowed() ? "AUDIO LOW (crypto fallback active)" : "PAUSED (poor quality)")
                                : "OK")
                            : "disabled";
                        const lines = [
                            `${timestamp} - <b>Audio Entropy Status:</b>`,
                            `&nbsp;&nbsp;Running: ${status.running ? "YES" : "NO"}`,
                            `&nbsp;&nbsp;Capture healthy: ${status.captureStalled ? "NO (no fresh audio samples)" : "YES"}`,
                            `&nbsp;&nbsp;Restarts enabled: ${status.desiredRunning ? "YES" : "NO"}`,
                            `&nbsp;&nbsp;Configured device ID: ${status.configuredDeviceId}`,
                            `&nbsp;&nbsp;Device: ${status.deviceName || "none"}`,
                            `&nbsp;&nbsp;Sample Rate: ${status.sampleRate} Hz`,
                            `&nbsp;&nbsp;Bytes Extracted: ${status.bytesExtracted}`,
                            `&nbsp;&nbsp;Buffer Level: ${status.bufferLevel} bytes`,
                            `&nbsp;&nbsp;Volume: ${status.volumePercent}% (avg: ${status.volumeAverage}%)`,
                            `&nbsp;&nbsp;White Noise: ${status.noisePercent}%`,
                            `&nbsp;&nbsp;Quality Gate: ${qualityStatus}`,
                            `&nbsp;&nbsp;Meter Active: ${audioEntropy.isMeterActive() ? "YES" : "NO"}`,
                            status.errorMessage ? `&nbsp;&nbsp;Error: ${status.errorMessage}` : "",
                        ].filter(Boolean);
                        const msg = lines.join("<BR>");
                        sessionStore.enqueue(navn, msg);
                        return res.type("text/plain").send("OK");
                    }
                }
            }

            case "RNGDUMP": {
                // Download raw random bytes for testing - SL only
                if (navn.toUpperCase() !== "SL") {
                    return res.status(403).type("text/plain").send("Only SL may download RNG data");
                }
                if (!ensureGmAuthorized(req, res, options.gmPassword)) {
                    return;
                }

                const bytesParam = req.query.bytes;
                const numBytes = Math.min(Math.max(1, Number(bytesParam) || 1024), 1024 * 1024 * 1024 * 1024); // Default 1KB, max 1TB

                // Pull bytes directly from the RNG service (same source as dice)
                const buffer = Buffer.alloc(numBytes);
                for (let i = 0; i < numBytes; i++) {
                    buffer[i] = rngService.sliceRnd(0, 255);
                }

                // Send as binary file download
                res.setHeader("Content-Type", "application/octet-stream");
                res.setHeader("Content-Disposition", `attachment; filename="rng_dump_${numBytes}.bin"`);
                res.setHeader("Content-Length", numBytes);
                return res.send(buffer);
            }

            case "QUOTA": {
                const quotaKom = String(req.query.QUOTAkom ?? req.query.quotakom ?? "").toLowerCase();
                if (!quotaKom) {
                    return res.status(400).type("text/plain").send("Missing QUOTAkom");
                }

                if (quotaKom === "get") {
                    // Any logged-in user can check their own quota
                    const targetName = navn.toUpperCase() === "SL"
                        ? String(req.query.target ?? "").trim()
                        : navn;
                    if (!targetName) {
                        return res.status(400).type("text/plain").send("Missing target");
                    }
                    const usage = webdavService_1.getCachedDiskUsage(options.usersRoot, targetName);
                    const quota = getUserQuota(targetName);
                    const available = Math.max(0, quota - usage);
                    return res.type("text/plain").send(`${usage},${quota},${available}`);
                }

                if (quotaKom === "set") {
                    if (!req.session?.isGM) {
                        return res.status(403).type("text/plain").send("Kun SL kan sette kvoter");
                    }
                    const target = String(req.query.target ?? "").trim();
                    if (!target) {
                        return res.status(400).type("text/plain").send("Missing target");
                    }
                    const limitRaw = String(req.query.limit ?? "").trim();
                    if (!limitRaw) {
                        return res.status(400).type("text/plain").send("Missing limit (e.g. 10GB, 500MB)");
                    }
                    const limitBytes = parseQuotaLimit(limitRaw);
                    if (limitBytes === null || limitBytes < 0) {
                        return res.status(400).type("text/plain").send("Invalid limit format. Use e.g. 10GB, 500MB, 1TB");
                    }
                    const user = users.get(target);
                    if (!user) {
                        return res.status(404).type("text/plain").send(`User '${target}' not found`);
                    }
                    user.quotaBytes = limitBytes;
                    saveUsers();
                    webdavService_1.invalidateUsageCache(target);
                    console.log(`[quota] SL set quota for '${target}' to ${limitBytes} bytes (${limitRaw})`);
                    return res.type("text/plain").send(`Kvote for '${target}' satt til ${formatBytes(limitBytes)}`);
                }

                if (quotaKom === "list") {
                    if (!req.session?.isGM) {
                        return res.status(403).type("text/plain").send("Kun SL kan se alle kvoter");
                    }
                    const lines = [];
                    let totalUsage = 0;
                    let totalQuota = 0;
                    for (const [uname, udata] of users) {
                        const usage = webdavService_1.getCachedDiskUsage(options.usersRoot, uname);
                        const quota = udata.quotaBytes ?? webdavService_1.DEFAULT_QUOTA;
                        totalUsage += usage;
                        totalQuota += quota;
                        lines.push(`${uname},${usage},${quota}`);
                    }
                    lines.push(`TOTAL,${totalUsage},${totalQuota}`);
                    return res.type("text/plain").send(lines.join("\n"));
                }

                return res.status(400).type("text/plain").send(`Unknown QUOTAkom=${quotaKom}`);
            }

            case "EXPORTSAVE": {
                const exportUsername = req.session?.username;
                if (!exportUsername) {
                    return res.status(401).type("text/plain").send("Login required");
                }
                if (!options.usersRoot) {
                    return res.status(500).type("text/plain").send("WebDAV storage not configured");
                }

                const { filename, content, system } = req.body || {};
                if (!filename || content === undefined || content === null) {
                    return res.status(400).type("text/plain").send("Missing filename or content");
                }

                // Sanitize filename
                const safeFilename = String(filename).replace(/[^a-zA-Z0-9._-]/g, "_")
                    .replace(/(?:\.json\.br)+$/gi, ".json.br")
                    .replace(/(?:\.br)+$/gi, ".br");
                if (!safeFilename || safeFilename === "." || safeFilename === "..") {
                    return res.status(400).type("text/plain").send("Invalid filename");
                }

                // Resolve system name from index
                const SYSTEM_NAMES = ['generelt','d6','gurps','mutant','tl','b5','wod','wodv2','loop','m0','labyrinth','ss'];
                const sysIdx = parseInt(String(system), 10);
                const systemName = (sysIdx >= 0 && sysIdx < SYSTEM_NAMES.length) ? SYSTEM_NAMES[sysIdx] : 'unknown';

                // Build target path, adding _1, _2 etc. if file already exists
                const safeName = exportUsername.replace(/[^a-zA-Z0-9._-]/g, "_");
                const userHome = path.join(options.usersRoot, safeName);
                const exportDir = path.join(userHome, "exports", systemName);
                let finalFilename = safeFilename;
                if (fs.existsSync(path.join(exportDir, safeFilename))) {
                    const extMatch = safeFilename.match(/(\.json\.br|\.json\.gz|\.br|\.gz|\.[^.]+)$/i);
                    const extIdx = extMatch && extMatch.index && extMatch.index > 0 ? extMatch.index : -1;
                    const baseName = extIdx > 0 ? safeFilename.substring(0, extIdx) : safeFilename;
                    const ext = extIdx > 0 && extMatch ? extMatch[0] : "";
                    let counter = 1;
                    while (fs.existsSync(path.join(exportDir, `${baseName}_${counter}${ext}`))) {
                        counter++;
                    }
                    finalFilename = `${baseName}_${counter}${ext}`;
                }
                const targetPath = path.join(exportDir, finalFilename);

                // Path traversal check
                if (!targetPath.startsWith(userHome)) {
                    return res.status(400).type("text/plain").send("Invalid path");
                }

                // Quota check
                const usage = webdavService_1.getCachedDiskUsage(options.usersRoot, safeName);
                const quota = getUserQuota(safeName);
                const contentSize = Buffer.byteLength(String(content), "utf-8");
                if (usage + contentSize > quota) {
                    return res.status(507).type("text/plain").send("Kvoten er full. Bruk quota-kommandoen for å se diskbruk.");
                }

                // Create directory and write file
                try {
                    if (!fs.existsSync(exportDir)) {
                        fs.mkdirSync(exportDir, { recursive: true });
                    }
                    const exportContent = Buffer.from(String(content), "utf-8");
                    await atomicFileWrite_1.writeFileAtomically({
                        targetPath,
                        transactionRoot: options.usersRoot,
                        buffer: exportContent,
                        expectedSize: exportContent.length,
                    });
                    webdavService_1.invalidateUsageCache(safeName);
                    permSvc.initPermissionsForNewEntry(exportDir, finalFilename, false, safeName, "users", options.usersRoot);
                    console.log("[export] File saved");
                    return res.type("text/plain").send(`Lagret: exports/${systemName}/${finalFilename}`);
                } catch (err) {
                    console.error(`[export] Failed to write ${targetPath}:`, err);
                    const status = err instanceof atomicFileWrite_1.AtomicFileWriteError ? err.status : 500;
                    const message = status === 507
                        ? "Ikke nok lagringsplass. Ingen eksisterende fil ble endret."
                        : "Feil ved lagring av fil";
                    return res.status(status).type("text/plain").send(message);
                }
            }

            case "IMPORTLIST": {
                const ilUsername = req.session?.username;
                if (!ilUsername) {
                    return res.status(401).type("text/plain").send("Login required");
                }
                if (!options.usersRoot) {
                    return res.status(500).type("text/plain").send("WebDAV storage not configured");
                }
                const IL_SYSTEM_NAMES = ['generelt','d6','gurps','mutant','tl','b5','wod','wodv2','loop','m0','labyrinth','ss'];
                const ilSysIdx = parseInt(String(req.query.system), 10);
                const ilSystemName = (ilSysIdx >= 0 && ilSysIdx < IL_SYSTEM_NAMES.length) ? IL_SYSTEM_NAMES[ilSysIdx] : 'unknown';
                const ilSafeName = ilUsername.replace(/[^a-zA-Z0-9._-]/g, "_");
                const ilExportDir = path.join(options.usersRoot, ilSafeName, "exports", ilSystemName);
                try {
                    if (!fs.existsSync(ilExportDir)) {
                        return res.type("text/plain").send("");
                    }
                    const entries = fs.readdirSync(ilExportDir, { withFileTypes: true });
                    const files = entries
                        .filter(e => e.isFile())
                        .map(e => ({ name: e.name, mtime: fs.statSync(path.join(ilExportDir, e.name)).mtimeMs }))
                        .sort((a, b) => b.mtime - a.mtime)
                        .map(e => e.name);
                    return res.type("text/plain").send(files.join(","));
                } catch (err) {
                    console.error(`[import] Failed to list ${ilExportDir}:`, err);
                    return res.status(500).type("text/plain").send("Feil ved listing av filer");
                }
            }

            case "IMPORTLOAD": {
                const ildUsername = req.session?.username;
                if (!ildUsername) {
                    return res.status(401).type("text/plain").send("Login required");
                }
                if (!options.usersRoot) {
                    return res.status(500).type("text/plain").send("WebDAV storage not configured");
                }
                const ILD_SYSTEM_NAMES = ['generelt','d6','gurps','mutant','tl','b5','wod','wodv2','loop','m0','labyrinth','ss'];
                const ildSysIdx = parseInt(String(req.query.system), 10);
                const ildSystemName = (ildSysIdx >= 0 && ildSysIdx < ILD_SYSTEM_NAMES.length) ? ILD_SYSTEM_NAMES[ildSysIdx] : 'unknown';
                const ildFilename = String(req.query.filename || "").replace(/[^a-zA-Z0-9._-]/g, "_");
                if (!ildFilename || ildFilename === "." || ildFilename === "..") {
                    return res.status(400).type("text/plain").send("Invalid filename");
                }
                const ildSafeName = ildUsername.replace(/[^a-zA-Z0-9._-]/g, "_");
                const ildUserHome = path.join(options.usersRoot, ildSafeName);
                const ildTargetPath = path.join(ildUserHome, "exports", ildSystemName, ildFilename);
                if (!ildTargetPath.startsWith(ildUserHome)) {
                    return res.status(400).type("text/plain").send("Invalid path");
                }
                try {
                    if (!fs.existsSync(ildTargetPath)) {
                        return res.status(404).type("text/plain").send("Filen finnes ikke");
                    }
                    const fileContent = fs.readFileSync(ildTargetPath, "utf-8");
                    return res.type("text/plain").send(fileContent);
                } catch (err) {
                    console.error(`[import] Failed to read ${ildTargetPath}:`, err);
                    return res.status(500).type("text/plain").send("Feil ved lesing av fil");
                }
            }

            // ---- Permission commands ----
            case "FCHMOD": {
                if (!ensureSessionAuth(req, res)) return;
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const chmodUser = req.session.username;
                const chmodMode = String(req.query.mode ?? req.body?.mode ?? "").trim();
                const chmodPath = String(req.query.path ?? req.body?.path ?? "").trim();
                if (!chmodMode || !chmodPath) return res.status(400).type("text/plain").send("Required: mode and path");
                const chmodResolved = resolveUserPath(options.usersRoot, chmodUser, chmodPath);
                if (!chmodResolved) return res.status(400).type("text/plain").send("Invalid path");
                if (!fs.existsSync(chmodResolved.absolutePath)) return res.status(404).type("text/plain").send("Not found");
                const chmodEntry = permSvc.getEntryPermissions(path.dirname(chmodResolved.absolutePath), path.basename(chmodResolved.absolutePath), options.usersRoot);
                if (chmodEntry.owner.toLowerCase() !== chmodUser.toLowerCase() && !req.session?.isGM) {
                    return res.status(403).type("text/plain").send("Only the owner or GM can change permissions");
                }
                let newMode: number;
                if (permSvc.isSymbolicMode(chmodMode)) {
                    const oldMode = permSvc.parseMode(chmodEntry.mode);
                    newMode = permSvc.applySymbolicMode(isNaN(oldMode) ? 0o644 : oldMode, chmodMode);
                } else {
                    newMode = permSvc.parseMode(chmodMode);
                    if (isNaN(newMode)) return res.status(400).type("text/plain").send("Invalid mode");
                }
                const oldSymbolic = permSvc.modeToSymbolic(permSvc.parseMode(chmodEntry.mode));
                permSvc.setEntryPermissions(path.dirname(chmodResolved.absolutePath), path.basename(chmodResolved.absolutePath), { mode: permSvc.modeToString(newMode) }, options.usersRoot);
                const newSymbolic = permSvc.modeToSymbolic(newMode);
                return res.type("text/plain").send(`${path.basename(chmodResolved.absolutePath)}: ${oldSymbolic} → ${newSymbolic}`);
            }
            case "FCHOWN": {
                if (!ensureSessionAuth(req, res)) return;
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const chownUser = req.session.username;
                const chownOwnerParam = String(req.query.owner ?? req.body?.owner ?? "").trim();
                const chownPath = String(req.query.path ?? req.body?.path ?? "").trim();
                if (!chownOwnerParam || !chownPath) return res.status(400).type("text/plain").send("Required: owner and path");
                const chownResolved = resolveUserPath(options.usersRoot, chownUser, chownPath);
                if (!chownResolved) return res.status(400).type("text/plain").send("Invalid path");
                if (!fs.existsSync(chownResolved.absolutePath)) return res.status(404).type("text/plain").send("Not found");
                const chownEntry = permSvc.getEntryPermissions(path.dirname(chownResolved.absolutePath), path.basename(chownResolved.absolutePath), options.usersRoot);
                // Parse owner[:group]
                const chownParts = chownOwnerParam.split(":");
                const newOwner = chownParts[0] || null;
                const newGroup = chownParts.length > 1 ? chownParts[1] : null;
                // Authorization
                if (newOwner && newOwner.toLowerCase() !== chownUser.toLowerCase() && !req.session?.isGM) {
                    if (newOwner.toLowerCase() !== chownEntry.owner.toLowerCase()) {
                        return res.status(403).type("text/plain").send("Only GM can change owner to another user");
                    }
                }
                if (newGroup) {
                    if (!req.session?.isGM) {
                        if (chownEntry.owner.toLowerCase() !== chownUser.toLowerCase()) {
                            return res.status(403).type("text/plain").send("Only the owner or GM can change group");
                        }
                        const myGroups = getUserGroups(chownUser);
                        if (!myGroups.some(g => g.toLowerCase() === newGroup.toLowerCase())) {
                            return res.status(403).type("text/plain").send(`You are not a member of group '${newGroup}'`);
                        }
                    }
                    if (!groups.has(newGroup) && newGroup !== "users") {
                        return res.status(404).type("text/plain").send(`Group '${newGroup}' not found`);
                    }
                }
                const updates: any = {};
                if (newOwner) updates.owner = newOwner;
                if (newGroup) updates.group = newGroup;
                permSvc.setEntryPermissions(path.dirname(chownResolved.absolutePath), path.basename(chownResolved.absolutePath), updates, options.usersRoot);
                return res.type("text/plain").send(`${path.basename(chownResolved.absolutePath)}: owner=${newOwner || chownEntry.owner} group=${newGroup || chownEntry.group}`);
            }
            case "FCHGRP": {
                if (!ensureSessionAuth(req, res)) return;
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const chgrpUser = req.session.username;
                const chgrpGroup = String(req.query.group ?? req.body?.group ?? "").trim();
                const chgrpPath = String(req.query.path ?? req.body?.path ?? "").trim();
                if (!chgrpGroup || !chgrpPath) return res.status(400).type("text/plain").send("Required: group and path");
                const chgrpResolved = resolveUserPath(options.usersRoot, chgrpUser, chgrpPath);
                if (!chgrpResolved) return res.status(400).type("text/plain").send("Invalid path");
                if (!fs.existsSync(chgrpResolved.absolutePath)) return res.status(404).type("text/plain").send("Not found");
                const chgrpEntry = permSvc.getEntryPermissions(path.dirname(chgrpResolved.absolutePath), path.basename(chgrpResolved.absolutePath), options.usersRoot);
                if (!req.session?.isGM) {
                    if (chgrpEntry.owner.toLowerCase() !== chgrpUser.toLowerCase()) {
                        return res.status(403).type("text/plain").send("Only the owner or GM can change group");
                    }
                    const myGroups = getUserGroups(chgrpUser);
                    if (!myGroups.some(g => g.toLowerCase() === chgrpGroup.toLowerCase())) {
                        return res.status(403).type("text/plain").send(`You are not a member of group '${chgrpGroup}'`);
                    }
                }
                if (!groups.has(chgrpGroup) && chgrpGroup !== "users") {
                    return res.status(404).type("text/plain").send(`Group '${chgrpGroup}' not found`);
                }
                permSvc.setEntryPermissions(path.dirname(chgrpResolved.absolutePath), path.basename(chgrpResolved.absolutePath), { group: chgrpGroup }, options.usersRoot);
                return res.type("text/plain").send(`${path.basename(chgrpResolved.absolutePath)}: group=${chgrpGroup}`);
            }

            case "FLS": {
                const flsUser = req.session?.username;
                if (!flsUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const flsResolved = resolveUserPath(options.usersRoot, flsUser, String(req.query.path || ""));
                if (!flsResolved) return res.status(400).type("text/plain").send("Invalid path");
                const flsTarget = flsResolved.absolutePath;
                return (async () => {
                    const showAll = String(req.query.showall || "") === "1";
                    const cacheKey = getFlsCacheKey(flsUser, flsTarget, showAll);
                    const cachedNegative = getCachedFlsNegativeResult(cacheKey);
                    if (cachedNegative) {
                        return res.status(cachedNegative.status).type("text/plain").send(cachedNegative.body);
                    }

                    let listPromise = flsInFlight.get(cacheKey);
                    if (!listPromise) {
                        listPromise = safeDirectoryList_1.runDirectoryListOperation(`http:FLS:${flsUser}`, async () => {
                            const targetStat = await safeDirectoryList_1.withFsTimeout(
                                fs.promises.lstat(flsTarget),
                                5000,
                                "preflight-lstat",
                                "FLS_TIMEOUT"
                            );
                            if (!targetStat.isDirectory()) {
                                throw safeDirectoryList_1.makeFsCodeError("ENOTDIR", "Not a directory", flsTarget);
                            }

                            const flsIsGM = req.session?.isGM || false;
                            const flsGroups = getUserGroups(flsUser);
                            if (!permSvc.checkDirPermission(flsUser, flsGroups, flsIsGM, flsTarget, "read", options.usersRoot) ||
                                !permSvc.checkDirPermission(flsUser, flsGroups, flsIsGM, flsTarget, "execute", options.usersRoot)) {
                                throw safeDirectoryList_1.makeFsCodeError("EACCES", "Permission denied", flsTarget);
                            }

                            return safeDirectoryList_1.listDirectoryForClient({
                                dirPath: flsTarget,
                                showAll,
                                usersRoot: options.usersRoot,
                                permSvc,
                                statConcurrency: FLS_STAT_CONCURRENCY,
                                timeoutPrefix: "FLS_TIMEOUT",
                                skipRootLstat: true,
                            });
                        });
                        flsInFlight.set(cacheKey, listPromise);
                        listPromise.then(
                            () => flsInFlight.delete(cacheKey),
                            () => flsInFlight.delete(cacheKey)
                        );
                    }

                try {
                    const result = await listPromise;
                    return res.json(result);
                } catch (err) {
                    const response = getFlsErrorResponse(err);
                    cacheFlsNegativeResult(cacheKey, response);
                    if (safeDirectoryList_1.isExpectedDirectoryListError(err)) {
                        console.warn(`[fls] ${response.body} listing ${flsTarget}: ${safeDirectoryList_1.getShortDirectoryListError(err)}`);
                    } else {
                        console.error(`[fls] Error listing ${flsTarget}:`, err);
                    }
                    return res.status(response.status).type("text/plain").send(response.body);
                }
                })();
            }

            case "FMKDIR": {
                const mkdirUser = req.session?.username;
                if (!mkdirUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const mkdirRelPath = String(req.query.path || "");
                if (!mkdirRelPath) return res.status(400).type("text/plain").send("Missing path");
                const mkdirResolved = resolveUserPath(options.usersRoot, mkdirUser, mkdirRelPath);
                if (!mkdirResolved) return res.status(400).type("text/plain").send("Invalid path");
                const mkdirTarget = mkdirResolved.absolutePath;
                const mkdirIsGM = req.session?.isGM || false;
                const mkdirGroups = getUserGroups(mkdirUser);
                const mkdirParent = path.dirname(mkdirTarget);
                if (!permSvc.checkDirPermission(mkdirUser, mkdirGroups, mkdirIsGM, mkdirParent, "write", options.usersRoot) ||
                    !permSvc.checkDirPermission(mkdirUser, mkdirGroups, mkdirIsGM, mkdirParent, "execute", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                try {
                    if (fs.existsSync(mkdirTarget)) {
                        if (fs.statSync(mkdirTarget).isDirectory()) return res.type("text/plain").send("OK");
                        return res.status(409).type("text/plain").send("Already exists");
                    }
                    fs.mkdirSync(mkdirTarget, { recursive: true });
                    const mkdirPrimary = getPrimaryGroup(mkdirUser);
                    permSvc.initPermissionsForNewEntry(mkdirParent, path.basename(mkdirTarget), true, mkdirUser, mkdirPrimary, options.usersRoot);
                    permSvc.initDirectoryPermissionsFile(mkdirTarget, mkdirUser, mkdirPrimary);
                    return res.type("text/plain").send("OK");
                } catch (err) {
                    console.error(`[fmkdir] Error creating ${mkdirTarget}:`, err);
                    return res.status(500).type("text/plain").send("Error creating directory");
                }
            }

            case "FRM": {
                const frmUser = req.session?.username;
                if (!frmUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const frmRelPath = String(req.query.path || "");
                if (!frmRelPath) return res.status(400).type("text/plain").send("Missing path");
                const frmResolved = resolveUserPath(options.usersRoot, frmUser, frmRelPath);
                if (!frmResolved) return res.status(400).type("text/plain").send("Invalid path");
                const frmTarget = frmResolved.absolutePath;
                const frmIsGM = req.session?.isGM || false;
                const frmGroups = getUserGroups(frmUser);
                const frmParent = path.dirname(frmTarget);
                if (!permSvc.checkDirPermission(frmUser, frmGroups, frmIsGM, frmParent, "write", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                return (async () => {
                    try {
                        cleanupDeletePendingDirBestEffort(frmResolved.userHome);
                        let frmStat;
                        try {
                            frmStat = await fs.promises.stat(frmTarget);
                        } catch (error: any) {
                            if (String(error?.code || "").toUpperCase() === "ENOENT") {
                                return res.status(404).type("text/plain").send("File not found");
                            }
                            throw error;
                        }
                        if (frmStat.isDirectory()) return res.status(400).type("text/plain").send("Is a directory, use frmdir");
                        const frmDelete = await unlinkFileWithRetry(frmTarget);
                        if (!frmDelete.deleted && await tryForceDeleteWindowsFile(frmTarget)) {
                            return sendFileDeleteOk(res, frmParent, path.basename(frmTarget), frmResolved.homeOwner);
                        }
                        if (!frmDelete.deleted) {
                            if (isVersionedTtrpgSnapshotPath(frmTarget) && isTransientWindowsDeleteError(frmDelete.lastError)) {
                                // Draft/live snapshot cleanup is best effort; Windows indexing/AV often keeps the
                                // file open briefly, so let a later cleanup pass handle it.
                                return res.type("text/plain").send("OK");
                            }
                            if (isTransientWindowsDeleteError(frmDelete.lastError) && await tryMoveFileToDeletePending(frmTarget, frmResolved.userHome)) {
                                return sendFileDeleteOk(res, frmParent, path.basename(frmTarget), frmResolved.homeOwner);
                            }
                            throw (frmDelete.lastError || new Error("DELETE_FAILED"));
                        }
                        return sendFileDeleteOk(res, frmParent, path.basename(frmTarget), frmResolved.homeOwner);
                    } catch (err) {
                        if (await tryForceDeleteWindowsFile(frmTarget)) {
                            return sendFileDeleteOk(res, frmParent, path.basename(frmTarget), frmResolved.homeOwner);
                        }
                        if (isTransientWindowsDeleteError(err) && await tryMoveFileToDeletePending(frmTarget, frmResolved.userHome)) {
                            return sendFileDeleteOk(res, frmParent, path.basename(frmTarget), frmResolved.homeOwner);
                        }
                        console.error(`[frm] Error deleting ${frmTarget}:`, err);
                        const frmErrMessage = err && err.message ? err.message : String(err || "Error deleting file");
                        const frmErrCode = err && err.code ? String(err.code || "").trim() : "";
                        return res.status(500).type("text/plain").send(`Error deleting file: ${frmErrCode ? (frmErrCode + " ") : ""}${frmErrMessage}`);
                    }
                })();
            }

            case "FRMDIR": {
                const frmdUser = req.session?.username;
                if (!frmdUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const frmdRelPath = String(req.query.path || "");
                if (!frmdRelPath) return res.status(400).type("text/plain").send("Missing path");
                const frmdResolved = resolveUserPath(options.usersRoot, frmdUser, frmdRelPath);
                if (!frmdResolved) return res.status(400).type("text/plain").send("Invalid path");
                const frmdTarget = frmdResolved.absolutePath;
                const frmdIsGM = req.session?.isGM || false;
                const frmdGroups = getUserGroups(frmdUser);
                const frmdParent = path.dirname(frmdTarget);
                if (!permSvc.checkDirPermission(frmdUser, frmdGroups, frmdIsGM, frmdParent, "write", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                return (async () => {
                    try {
                        let frmdStat;
                        try {
                            frmdStat = await fs.promises.stat(frmdTarget);
                        } catch (error: any) {
                            if (String(error?.code || "").toUpperCase() === "ENOENT") {
                                return res.status(404).type("text/plain").send("Directory not found");
                            }
                            throw error;
                        }
                        if (!frmdStat.isDirectory()) return res.status(400).type("text/plain").send("Not a directory");
                        const entries = (await fs.promises.readdir(frmdTarget)).filter(e => !permSvc.isPermissionsFile(e));
                        if (entries.length > 0) return res.status(409).type("text/plain").send("Directory not empty");
                        // Remove .permissions.json if present, then remove dir.
                        const permFile = path.join(frmdTarget, permSvc.PERMISSIONS_FILENAME);
                        if (await pathExistsAsync(permFile)) {
                            const permDelete = await unlinkFileWithRetry(permFile);
                            if (!permDelete.deleted && await tryForceDeleteWindowsFile(permFile)) {
                                // deleted by force path
                            }
                            if (await pathExistsAsync(permFile)) {
                                throw (permDelete.lastError || new Error("PERMISSIONS_DELETE_FAILED"));
                            }
                        }
                        await fs.promises.rmdir(frmdTarget);
                        removeEntryPermissionsBestEffort(
                            frmdParent,
                            path.basename(frmdTarget),
                            frmdTarget
                        );
                        return res.type("text/plain").send("OK");
                    } catch (err) {
                        console.error(`[frmdir] Error removing ${frmdTarget}:`, err);
                        return res.status(500).type("text/plain").send("Error removing directory");
                    }
                })();
            }

            case "FDOWNLOAD": {
                const fdlUser = req.session?.username;
                if (!fdlUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const fdlRelPath = String(req.query.path || "");
                if (!fdlRelPath) return res.status(400).type("text/plain").send("Missing path");
                const fdlResolved = resolveUserPath(options.usersRoot, fdlUser, fdlRelPath);
                if (!fdlResolved) return res.status(400).type("text/plain").send("Invalid path");
                const fdlTarget = fdlResolved.absolutePath;
                const fdlIsGM = req.session?.isGM || false;
                const fdlGroups = getUserGroups(fdlUser);
                if (!permSvc.checkPermission(fdlUser, fdlGroups, fdlIsGM, fdlTarget, "read", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                try {
                    if (!fs.existsSync(fdlTarget)) return res.status(404).type("text/plain").send("File not found");
                    const fdlStat = fs.statSync(fdlTarget);
                    if (fdlStat.isDirectory()) return res.status(400).type("text/plain").send("Is a directory");
                    let dlFilename = path.basename(fdlRelPath);
                    const doDecompress = req.query.decompress === "1" && dlFilename.endsWith(".br");
                    const rawDownload = req.query.raw === "1";
                    const rawViewMode = req.query.view === "1";
                    const rawMetaOnly = req.query.meta === "1";
                    const requestedMaxBytes = req.query.maxBytes != null
                        ? Number(req.query.maxBytes)
                        : null;
                    if (requestedMaxBytes != null &&
                        (!Number.isSafeInteger(requestedMaxBytes) || requestedMaxBytes <= 0)) {
                        return res.status(400).type("text/plain").send("Invalid maximum download size");
                    }
                    if (requestedMaxBytes != null && fdlStat.size > requestedMaxBytes) {
                        return res.status(413).type("text/plain").send("File exceeds requested in-memory download limit");
                    }
                    const rangeHeader = String(req.headers.range || "").trim();
                    const hasQueryRange = req.query.rangeStart != null || req.query.rangeEnd != null;
                    const parsedHeaderRange = hasQueryRange
                        ? null
                        : parseSingleHttpByteRange(rangeHeader, fdlStat.size);
                    const rawRangeStart = req.query.rangeStart != null
                        ? Number(req.query.rangeStart)
                        : (parsedHeaderRange && parsedHeaderRange !== "invalid" ? parsedHeaderRange.start : null);
                    const rawRangeEnd = req.query.rangeEnd != null
                        ? Number(req.query.rangeEnd)
                        : (parsedHeaderRange && parsedHeaderRange !== "invalid" ? parsedHeaderRange.end : null);
                    const hasRequestedRange = hasQueryRange || parsedHeaderRange !== null;
                    if (rawDownload) {
                        if (doDecompress && (rawMetaOnly || hasRequestedRange)) {
                            return res.status(400).type("text/plain").send("Decompressed ranged/meta download is not supported");
                        }
                        if (rawMetaOnly) {
                            return res.json({ filename: dlFilename, size: fdlStat.size });
                        }
                        res.setHeader("Cache-Control", "no-store");
                        res.setHeader("Content-Type", rawViewMode ? inferInlineDownloadContentType(dlFilename) : "application/octet-stream");
                        res.setHeader("Accept-Ranges", "bytes");
                        res.setHeader("X-Download-Filename", encodeURIComponent(dlFilename));
                        res.setHeader("Content-Disposition", `${rawViewMode ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(dlFilename)}`);
                        if (doDecompress) {
                            dlFilename = dlFilename.slice(0, -3); // strip .br
                            res.setHeader("Content-Type", rawViewMode ? inferInlineDownloadContentType(dlFilename) : "application/octet-stream");
                            res.setHeader("X-Download-Filename", encodeURIComponent(dlFilename));
                            res.setHeader("Content-Disposition", `${rawViewMode ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(dlFilename)}`);
                            res.removeHeader("Accept-Ranges");
                            res.setHeader("Cache-Control", "no-store, no-transform");
                            const limit = Math.min(
                                configuredByteLimit("TSIM_BROTLI_STREAM_MAX_BYTES", 256 * MiB, 1024 * MiB),
                                requestedMaxBytes ?? Infinity,
                            );
                            await withFileReadSignal(res, (signal) => consumeLocalFile(fdlTarget, {
                                brotli: true, maxInputBytes: limit, maxOutputBytes: limit, signal,
                            }, async (chunks) => {
                                for await (const chunk of chunks) {
                                    signal.throwIfAborted();
                                    if (!res.write(chunk)) await once(res, "drain", { signal });
                                }
                            }));
                            return res.end();
                        }
                        if (parsedHeaderRange === "invalid") {
                            res.setHeader("Content-Range", `bytes */${fdlStat.size}`);
                            return res.status(416).type("text/plain").send("Requested range not satisfiable");
                        }
                        let streamStart: number | undefined;
                        let streamEnd: number | undefined;
                        if (rawRangeStart != null || rawRangeEnd != null) {
                            if ((rawRangeStart != null && (!Number.isFinite(rawRangeStart) || rawRangeStart < 0)) ||
                                (rawRangeEnd != null && (!Number.isFinite(rawRangeEnd) || rawRangeEnd < 0))) {
                                return res.status(400).type("text/plain").send("Invalid byte range");
                            }
                            streamStart = rawRangeStart != null ? Math.floor(rawRangeStart) : 0;
                            streamEnd = rawRangeEnd != null ? Math.floor(rawRangeEnd) : (fdlStat.size - 1);
                            if (streamStart >= fdlStat.size) {
                                res.setHeader("Content-Range", `bytes */${fdlStat.size}`);
                                return res.status(416).type("text/plain").send("Requested range not satisfiable");
                            }
                            if (streamEnd < streamStart) {
                                return res.status(400).type("text/plain").send("Invalid byte range");
                            }
                            streamEnd = Math.min(streamEnd, fdlStat.size - 1);
                            res.status(206);
                            res.setHeader("Content-Range", `bytes ${streamStart}-${streamEnd}/${fdlStat.size}`);
                            res.setHeader("Content-Length", String((streamEnd - streamStart) + 1));
                        } else {
                            res.setHeader("Content-Length", String(fdlStat.size));
                        }
                        const source = fs.createReadStream(fdlTarget, (typeof streamStart === "number" || typeof streamEnd === "number")
                            ? { start: streamStart, end: streamEnd }
                            : undefined);
                        source.on("error", (err) => {
                            console.error(`[fdownload] Stream error reading ${fdlTarget}:`, err);
                            if (!res.headersSent) {
                                res.status(500).type("text/plain").send("Error reading file");
                            } else {
                                res.destroy(err as Error);
                            }
                        });
                        req.on("close", () => {
                            source.destroy();
                        });
                        return source.pipe(res);
                    }
                    const maxLegacyInlineBytes = 64 * 1024 * 1024;
                    if (fdlStat.size > maxLegacyInlineBytes) {
                        return res.status(413).type("text/plain").send("File too large for inline download; use raw");
                    }
                    const limit = Math.min(requestedMaxBytes ?? Infinity, maxLegacyInlineBytes);
                    const fileData = await withFileReadSignal(res, (signal) => consumeLocalFile(fdlTarget, {
                        brotli: doDecompress, maxInputBytes: limit, maxOutputBytes: limit, signal,
                    }, async (chunks) => {
                        const parts = [];
                        for await (const chunk of chunks) parts.push(chunk);
                        return Buffer.concat(parts);
                    }));
                    if (doDecompress) dlFilename = dlFilename.slice(0, -3);
                    const b64 = fileData.toString("base64");
                    return res.json({ filename: dlFilename, content: b64, size: fileData.length });
                } catch (err) {
                    return sendFileReadFailure(res, err);
                }
            }

            case "FMV": {
                const fmvUser = req.session?.username;
                if (!fmvUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const fmvSrcResolved = resolveUserPath(options.usersRoot, fmvUser, String(req.query.src || ""));
                const fmvDstResolved = resolveUserPath(options.usersRoot, fmvUser, String(req.query.dst || ""));
                if (!fmvSrcResolved || !fmvDstResolved) return res.status(400).type("text/plain").send("Invalid path");
                const fmvSrcPath = fmvSrcResolved.absolutePath;
                const fmvDstPath = fmvDstResolved.absolutePath;
                const fmvIsGM = req.session?.isGM || false;
                const fmvGroups = getUserGroups(fmvUser);
                if (!permSvc.checkDirPermission(fmvUser, fmvGroups, fmvIsGM, path.dirname(fmvSrcPath), "write", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied (source)");
                }
                if (!permSvc.checkDirPermission(fmvUser, fmvGroups, fmvIsGM, path.dirname(fmvDstPath), "write", options.usersRoot) ||
                    !permSvc.checkDirPermission(fmvUser, fmvGroups, fmvIsGM, path.dirname(fmvDstPath), "execute", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied (destination)");
                }
                try {
                    if (!fs.existsSync(fmvSrcPath)) return res.status(404).type("text/plain").send("Source not found");
                    if (fs.existsSync(fmvDstPath)) return res.status(409).type("text/plain").send("Destination already exists");
                    const dstDir = path.dirname(fmvDstPath);
                    if (!fs.existsSync(dstDir)) fs.mkdirSync(dstDir, { recursive: true });
                    fs.renameSync(fmvSrcPath, fmvDstPath);
                    permSvc.movePermissions(path.dirname(fmvSrcPath), path.basename(fmvSrcPath), path.dirname(fmvDstPath), path.basename(fmvDstPath), options.usersRoot);
                    return res.type("text/plain").send("OK");
                } catch (err) {
                    console.error(`[fmv] Error moving ${fmvSrcPath} -> ${fmvDstPath}:`, err);
                    return res.status(500).type("text/plain").send("Error moving file");
                }
            }

            case "FCP": {
                const fcpUser = req.session?.username;
                if (!fcpUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const fcpSrcResolved = resolveUserPath(options.usersRoot, fcpUser, String(req.query.src || ""));
                const fcpDstResolved = resolveUserPath(options.usersRoot, fcpUser, String(req.query.dst || ""));
                if (!fcpSrcResolved || !fcpDstResolved) return res.status(400).type("text/plain").send("Invalid path");
                const fcpSrcPath = fcpSrcResolved.absolutePath;
                const fcpDstPath = fcpDstResolved.absolutePath;
                const fcpIsGM = req.session?.isGM || false;
                const fcpGroups = getUserGroups(fcpUser);
                if (!permSvc.checkPermission(fcpUser, fcpGroups, fcpIsGM, fcpSrcPath, "read", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied (source)");
                }
                if (!permSvc.checkDirPermission(fcpUser, fcpGroups, fcpIsGM, path.dirname(fcpDstPath), "write", options.usersRoot) ||
                    !permSvc.checkDirPermission(fcpUser, fcpGroups, fcpIsGM, path.dirname(fcpDstPath), "execute", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied (destination)");
                }
                try {
                    if (!fs.existsSync(fcpSrcPath)) return res.status(404).type("text/plain").send("Source not found");
                    const fcpOverwrite = String(req.query.overwrite || "") === "1";
                    const fcpDestinationExists = fs.existsSync(fcpDstPath);
                    if (fcpDestinationExists && !fcpOverwrite) {
                        return res.status(409).type("text/plain").send("Destination already exists");
                    }
                    const fcpStat = fs.statSync(fcpSrcPath);
                    const dstDir = path.dirname(fcpDstPath);
                    if (!fs.existsSync(dstDir)) fs.mkdirSync(dstDir, { recursive: true });
                    const fcpPrimary = getPrimaryGroup(fcpUser);
                    if (fcpStat.isDirectory()) {
                        if (fcpDestinationExists) {
                            return res.status(409).type("text/plain").send("Directory overwrite is not supported");
                        }
                        // Recursive directory copy with permission propagation
                        const copyRecursive = (src: string, dst: string) => {
                            const entries = fs.readdirSync(src, { withFileTypes: true });
                            fs.mkdirSync(dst, { recursive: true });
                            permSvc.initDirectoryPermissionsFile(dst, fcpUser, fcpPrimary);
                            for (const entry of entries) {
                                if (permSvc.isPermissionsFile(entry.name)) continue;
                                const srcPath = path.join(src, entry.name);
                                const dstPath = path.join(dst, entry.name);
                                if (entry.isDirectory()) {
                                    copyRecursive(srcPath, dstPath);
                                    permSvc.copyPermissions(src, entry.name, dst, entry.name, fcpUser, options.usersRoot);
                                } else {
                                    fs.copyFileSync(srcPath, dstPath);
                                    permSvc.copyPermissions(src, entry.name, dst, entry.name, fcpUser, options.usersRoot);
                                }
                            }
                        };
                        copyRecursive(fcpSrcPath, fcpDstPath);
                        permSvc.initPermissionsForNewEntry(dstDir, path.basename(fcpDstPath), true, fcpUser, fcpPrimary, options.usersRoot);
                    } else {
                        await atomicFileWrite_1.writeFileAtomically({
                            targetPath: fcpDstPath,
                            transactionRoot: options.usersRoot,
                            sourcePath: fcpSrcPath,
                            expectedSize: fcpStat.size,
                            priority: "critical",
                        });
                        permSvc.copyPermissions(path.dirname(fcpSrcPath), path.basename(fcpSrcPath), dstDir, path.basename(fcpDstPath), fcpUser, options.usersRoot);
                    }
                    return res.type("text/plain").send("OK");
                } catch (err) {
                    console.error(`[fcp] Error copying ${fcpSrcPath} -> ${fcpDstPath}:`, err);
                    if (err instanceof atomicFileWrite_1.AtomicFileWriteError) {
                        res.setHeader("X-TSim-Error-Code", err.code);
                        if (err.retryAfterMs > 0) {
                            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
                        }
                        return res.status(err.status).type("text/plain").send(err.code);
                    }
                    return res.status(500).type("text/plain").send("Error copying file");
                }
            }

            case "FLN": {
                const flnUser = req.session?.username;
                if (!flnUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const flnTargetResolved = resolveUserPath(options.usersRoot, flnUser, String(req.query.target || ""));
                const flnLinkResolved = resolveUserPath(options.usersRoot, flnUser, String(req.query.link || ""));
                if (!flnTargetResolved || !flnLinkResolved) return res.status(400).type("text/plain").send("Invalid path");
                const flnTargetPath = flnTargetResolved.absolutePath;
                const flnLinkPath = flnLinkResolved.absolutePath;
                const flnIsGM = req.session?.isGM || false;
                const flnGroups = getUserGroups(flnUser);
                if (!permSvc.checkDirPermission(flnUser, flnGroups, flnIsGM, path.dirname(flnLinkPath), "write", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                try {
                    if (!fs.existsSync(flnTargetPath)) return res.status(404).type("text/plain").send("Target not found");
                    if (fs.existsSync(flnLinkPath)) return res.status(409).type("text/plain").send("Link already exists");
                    const linkDir = path.dirname(flnLinkPath);
                    if (!fs.existsSync(linkDir)) fs.mkdirSync(linkDir, { recursive: true });
                    const relativePath = path.relative(linkDir, flnTargetPath);
                    fs.symlinkSync(relativePath, flnLinkPath);
                    return res.type("text/plain").send("OK");
                } catch (err) {
                    console.error(`[fln] Error creating symlink ${flnLinkPath} -> ${flnTargetPath}:`, err);
                    return res.status(500).type("text/plain").send("Error creating symlink");
                }
            }

            case "FCAT": {
                const fcatUser = req.session?.username;
                if (!fcatUser) return res.status(401).type("text/plain").send("Login required");
                if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");
                const fcatRelPath = String(req.query.path || "");
                if (!fcatRelPath) return res.status(400).type("text/plain").send("Missing path");
                const fcatResolved = resolveUserPath(options.usersRoot, fcatUser, fcatRelPath);
                if (!fcatResolved) return res.status(400).type("text/plain").send("Invalid path");
                const fcatTarget = fcatResolved.absolutePath;
                const fcatIsGM = req.session?.isGM || false;
                const fcatGroups = getUserGroups(fcatUser);
                if (!permSvc.checkPermission(fcatUser, fcatGroups, fcatIsGM, fcatTarget, "read", options.usersRoot)) {
                    return res.status(403).type("text/plain").send("Permission denied");
                }
                try {
                    if (!fs.existsSync(fcatTarget)) return res.status(404).type("text/plain").send("File not found");
                    const fcatStat = fs.statSync(fcatTarget);
                    if (fcatStat.isDirectory()) return res.status(400).type("text/plain").send("Is a directory");
                    const text = await withFileReadSignal(res, (signal) => previewLocalFile(
                        fcatTarget, fcatRelPath.endsWith(".br"), 10240, signal,
                    ));
                    return res.type("text/plain").send(text);
                } catch (err) {
                    return sendFileReadFailure(res, err);
                }
            }

            // ---- Game GM system handlers ----
            case "GAMECREATE": {
                const gcUser = req.session?.username;
                if (!gcUser) return res.status(401).type("text/plain").send("Login required");
                const gcName = String(req.query.name || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
                if (!gcName || gcName.length < 2) return res.status(400).type("text/plain").send("Invalid game name (min 2 chars, a-z 0-9 _ -)");
                if (games.has(gcName)) return res.status(409).type("text/plain").send("Game name already exists");
                const gcSystem = parseInt(String(req.query.system || "0"), 10);
                games.set(gcName, {
                    system: gcSystem,
                    gm: gcUser,
                    players: {},
                    broadcast: {},
                    created: new Date().toISOString()
                });
                saveGames();
                console.log("[game] Game created");
                return res.type("text/plain").send(`Game '${gcName}' created. You are GM.`);
            }
            case "GAMEDELETE": {
                const gdUser = req.session?.username;
                if (!gdUser) return res.status(401).type("text/plain").send("Login required");
                const gdName = String(req.query.name || "").trim().toLowerCase();
                const gdGame = games.get(gdName);
                if (!gdGame) return res.status(404).type("text/plain").send("Game not found");
                const gdIsAdmin = users.get(gdUser)?.isSL === true || users.get(gdUser)?.isGM === true;
                if (gdGame.gm === gdUser || gdIsAdmin) {
                    // GM or SL: destroy entire game
                    clearActiveGameMembers(gdName, gdGame);
                    games.delete(gdName);
                    saveGames();
                    console.log("[game] Game deleted");
                    return res.type("text/plain").send(`Game '${gdName}' deleted.`);
                }
                // Player: leave permanently
                if (gdGame.players[gdUser]) {
                    delete gdGame.players[gdUser];
                    delete gdGame.broadcast[gdUser];
                    // Remove this player from all broadcast target lists
                    for (const targets of Object.values(gdGame.broadcast)) {
                        const idx = targets.indexOf(gdUser);
                        if (idx !== -1) targets.splice(idx, 1);
                    }
                    clearActiveGame(gdUser, gdName);
                    saveGames();
                    console.log("[game] Game left");
                    return res.type("text/plain").send(`Left game '${gdName}' permanently.`);
                }
                return res.status(403).type("text/plain").send("You are not in this game");
            }
            case "GAMEINVITE": {
                const giUser = req.session?.username;
                if (!giUser) return res.status(401).type("text/plain").send("Login required");
                const giGameName = activeGames.get(giUser);
                if (!giGameName) return res.status(400).type("text/plain").send("Enter a game first (game enter)");
                const giGame = games.get(giGameName);
                if (!giGame || giGame.gm !== giUser) return res.status(403).type("text/plain").send("You are not GM of the active game");
                const giTarget = String(req.query.player || "").trim();
                if (!giTarget) return res.status(400).type("text/plain").send("Missing player name");
                if (!sessionStore.has(giTarget) && !users.has(giTarget)) return res.status(404).type("text/plain").send("Player not found");
                if (giGame.players[giTarget]) return res.status(409).type("text/plain").send("Player already in game");
                giGame.players[giTarget] = "invited";
                saveGames();
                // Send write notification
                const giMsg = `${giUser} invites you to game '${giGameName}'. Type: game accept ${giGameName}`;
                sessionStore.sendTo(giTarget, `W:${giUser}>${giMsg}`);
                console.log("[game] Invitation sent");
                return res.type("text/plain").send(`Invited ${giTarget} to '${giGameName}'.`);
            }
            case "GAMEUNINVITE": {
                const guUser = req.session?.username;
                if (!guUser) return res.status(401).type("text/plain").send("Login required");
                const guGameName = activeGames.get(guUser);
                if (!guGameName) return res.status(400).type("text/plain").send("Enter a game first");
                const guGame = games.get(guGameName);
                if (!guGame || guGame.gm !== guUser) return res.status(403).type("text/plain").send("You are not GM of the active game");
                const guTarget = String(req.query.player || "").trim();
                if (!guGame.players[guTarget]) return res.status(404).type("text/plain").send("Player not in game");
                delete guGame.players[guTarget];
                delete guGame.broadcast[guTarget];
                for (const targets of Object.values(guGame.broadcast)) {
                    const idx = targets.indexOf(guTarget);
                    if (idx !== -1) targets.splice(idx, 1);
                }
                clearActiveGame(guTarget, guGameName);
                saveGames();
                console.log("[game] Invitation revoked");
                return res.type("text/plain").send(`Removed ${guTarget} from '${guGameName}'.`);
            }
            case "GAMEACCEPT": {
                const gaUser = req.session?.username;
                if (!gaUser) return res.status(401).type("text/plain").send("Login required");
                const gaName = String(req.query.name || "").trim().toLowerCase();
                const gaGame = games.get(gaName);
                if (!gaGame) return res.status(404).type("text/plain").send("Game not found");
                if (gaGame.players[gaUser] !== "invited") return res.status(400).type("text/plain").send("No pending invitation");
                gaGame.players[gaUser] = "accepted";
                saveGames();
                // Notify GM
                sessionStore.sendTo(gaGame.gm, `W:${gaUser}>${gaUser} accepted invitation to '${gaName}'.`);
                console.log("[game] Invitation accepted");
                return res.type("text/plain").send(`Joined game '${gaName}'.`);
            }
            case "GAMEDECLINE": {
                const gdcUser = req.session?.username;
                if (!gdcUser) return res.status(401).type("text/plain").send("Login required");
                const gdcName = String(req.query.name || "").trim().toLowerCase();
                const gdcGame = games.get(gdcName);
                if (!gdcGame) return res.status(404).type("text/plain").send("Game not found");
                if (!gdcGame.players[gdcUser]) return res.status(400).type("text/plain").send("You are not in this game");
                delete gdcGame.players[gdcUser];
                clearActiveGame(gdcUser, gdcName);
                saveGames();
                console.log("[game] Invitation declined");
                return res.type("text/plain").send(`Declined game '${gdcName}'.`);
            }
            case "GAMEENTER": {
                const geUser = loginUsername;  // loginUsername = session.username || naam (fallback)
                if (!geUser) return res.status(401).type("text/plain").send("Login required");
                const geEpochRaw = String(req.query.sessionEpoch || "").trim();
                const geSessionEpoch = parseSessionEpoch(geEpochRaw);
                if (geEpochRaw && !geSessionEpoch) {
                    return res.status(400).type("text/plain").send("Invalid sessionEpoch");
                }
                const geSessionPhase = String(req.query.sessionPhase || "").trim().toLowerCase();
                const geSessionSource = String(req.query.browsertag || "").trim().slice(0, 160);
                const geOperationId = String(req.query.operationId || "").trim().slice(0, 120);
                const geJourneyId = String(req.get?.("x-tsim-journey-id") || req.query.journeyId || "").trim().slice(0, 120);
                if (geSessionPhase && !["prepare", "commit", "abort", "rollback"].includes(geSessionPhase)) {
                    return res.status(400).type("text/plain").send("Invalid sessionPhase");
                }
                if (geSessionPhase && !geSessionEpoch) {
                    return res.status(400).type("text/plain").send("sessionEpoch is required for sessionPhase");
                }
                if (geSessionPhase && !geSessionSource) {
                    return res.status(400).type("text/plain").send("browsertag is required for sessionPhase");
                }
                const geName = String(req.query.name || "").trim().toLowerCase();
                const geGame = games.get(geName);
                if (!geGame) return res.status(404).type("text/plain").send("Game not found");
                const geIsGm = geGame.gm === geUser;
                const geIsPlayer = geGame.players[geUser] === "accepted";
                if (!geIsGm && !geIsPlayer) return res.status(403).type("text/plain").send("You are not a member of this game");
                if (geSessionPhase === "prepare") {
                    if (!prepareGameSessionSwitch(geUser, geName, geSessionEpoch!, geSessionSource, geOperationId, geJourneyId)) {
                        return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                    }
                    recordJourney(options.journeyAuditService, {
                        journeyId: geJourneyId,
                        stage: "game-prepare",
                        source: "server",
                        outcome: "ok",
                        username: geUser,
                        operationId: geOperationId,
                        sessionEpoch: geSessionEpoch,
                        ip: getClientIp(req),
                    });
                    res.setHeader("X-TSim-Session-Epoch", String(geSessionEpoch));
                    return res.type("text/plain").send(`Prepared '${geName}' for atomic session switch.`);
                }
                if (geSessionPhase === "abort") {
                    if (!abortPreparedGameSessionSwitch(geUser, geName, geSessionEpoch!, geSessionSource, geOperationId)) {
                        return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                    }
                    res.setHeader("X-TSim-Session-Epoch", String(geSessionEpoch));
                    return res.type("text/plain").send(`Aborted prepared switch to '${geName}'.`);
                }
                const gePending = getPendingGameSessionSwitch(geUser);
                if (!geSessionPhase && gePending && activeGames.get(geUser) !== geName) {
                    return res.status(409).type("text/plain").send("SESSION_SWITCH_IN_PROGRESS");
                }
                if (
                    geSessionPhase === "rollback" &&
                    (
                        activeGameSessionEpochs.get(geUser) !== geSessionEpoch ||
                        activeGameSessionSources.get(geUser) !== geSessionSource
                    )
                ) {
                    return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                }
                const geApplied = geSessionPhase === "commit"
                    ? consumePreparedGameSessionSwitch(geUser, geName, geSessionEpoch!, geSessionSource, geOperationId)
                    : setActiveGame(
                        geUser,
                        geName,
                        geSessionEpoch,
                        geSessionSource,
                        geSessionPhase === "rollback"
                    );
                if (!geApplied) {
                    return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                }
                if (geSessionPhase === "rollback") pendingGameSessionSwitches.delete(geUser);
                // Auto-enable all→all broadcast only if GM has NEVER explicitly configured it
                // (broadcastInitialized prevents re-enabling after GM intentionally clears broadcast)
                if (geIsGm && !geGame.broadcastInitialized) {
                    if (!geGame.broadcast || Object.keys(geGame.broadcast).length === 0) {
                        geGame.broadcast = { "all": ["all"] };
                    }
                    geGame.broadcastInitialized = true;
                    saveGames();
                    console.log("[game] Initial broadcast enabled");
                }
                // Always sync broadcast rules to sessionStore for all currently-connected
                // game members. This also clears stale per-session broadcast targets when
                // game.broadcast is empty (for example after GAMEBROADCAST OFF).
                syncGameBroadcastToSessionStore(geGame, sessionStore);
                const role = geIsGm ? "GM" : "player";
                console.log("[game] Game entered");
                if (geSessionPhase === "commit") {
                    recordJourney(options.journeyAuditService, {
                        journeyId: geJourneyId,
                        stage: "game-committed",
                        source: "server",
                        outcome: "ok",
                        username: geUser,
                        operationId: geOperationId,
                        sessionEpoch: geSessionEpoch,
                        ip: getClientIp(req),
                    });
                }
                if (geSessionEpoch) res.setHeader("X-TSim-Session-Epoch", String(geSessionEpoch));
                return res.type("text/plain").send(`Entered '${geName}' as ${role}.`);
            }
            case "GAMEEXIT": {
                const gxUser = req.session?.username;
                if (!gxUser) return res.status(401).type("text/plain").send("Login required");
                const gxEpochRaw = String(req.query.sessionEpoch || "").trim();
                const gxSessionEpoch = parseSessionEpoch(gxEpochRaw);
                if (gxEpochRaw && !gxSessionEpoch) {
                    return res.status(400).type("text/plain").send("Invalid sessionEpoch");
                }
                const gxSessionPhase = String(req.query.sessionPhase || "").trim().toLowerCase();
                const gxSessionSource = String(req.query.browsertag || "").trim().slice(0, 160);
                if (gxSessionPhase && gxSessionPhase !== "rollback") {
                    return res.status(400).type("text/plain").send("Invalid sessionPhase");
                }
                if (gxSessionPhase && !gxSessionEpoch) {
                    return res.status(400).type("text/plain").send("sessionEpoch is required for sessionPhase");
                }
                if (gxSessionPhase && !gxSessionSource) {
                    return res.status(400).type("text/plain").send("browsertag is required for sessionPhase");
                }
                const gxName = activeGames.get(gxUser);
                if (!gxName) return res.status(400).type("text/plain").send("Not in any game");
                if (
                    gxSessionPhase === "rollback" &&
                    (
                        activeGameSessionEpochs.get(gxUser) !== gxSessionEpoch ||
                        activeGameSessionSources.get(gxUser) !== gxSessionSource
                    )
                ) {
                    return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                }
                if (!clearActiveGame(gxUser, gxName, gxSessionEpoch, gxSessionSource)) {
                    return res.status(409).type("text/plain").send("STALE_SESSION_EPOCH");
                }
                if (gxSessionPhase === "rollback") pendingGameSessionSwitches.delete(gxUser);
                console.log("[game] Game exited");
                return res.type("text/plain").send(`Exited '${gxName}'.`);
            }
            case "GAMELIST": {
                const glUser = req.session?.username;
                if (!glUser) return res.status(401).type("text/plain").send("Login required");
                const glAll = String(req.query.all || "") === "1";
                const glIsAdmin = users.get(glUser)?.isSL === true || users.get(glUser)?.isGM === true;
                const result: string[] = [];
                for (const [name, game] of games) {
                    if (glAll && glIsAdmin) {
                        const playerCount = Object.values(game.players).filter(s => s === "accepted").length;
                        const status = activeGames.get(game.gm) === name ? "active" : "dormant";
                        result.push(`${name}|${game.gm}|${game.system}|${playerCount}|${status}`);
                    } else if (game.gm === glUser || game.players[glUser]) {
                        const role = game.gm === glUser ? "GM" : game.players[glUser]!;
                        const playerCount = Object.values(game.players).filter(s => s === "accepted").length;
                        const entered = activeGames.get(glUser) === name;
                        const sheetUrl = game.defaultSheet?.url || "";
                        const sheetProtect = game.defaultSheet?.protect || "";
                        result.push(`${name}|${role}|${game.system}|${playerCount}|${entered ? "entered" : ""}|${sheetUrl}|${sheetProtect}`);
                    }
                }
                return res.type("text/plain").send(result.join("\n"));
            }
            case "GAMEINFO": {
                const giUser = loginUsername;
                if (!giUser) return res.status(401).type("text/plain").send("Login required");
                const giNameParam = String(req.query.name || "").trim().toLowerCase();
                const giName = giNameParam || activeGames.get(giUser) || "";
                const giGame2 = games.get(giName);
                if (!giGame2) return res.status(404).type("text/plain").send("Game not found");
                const giIsAdmin = users.get(giUser)?.isSL === true || users.get(giUser)?.isGM === true;
                const giIsMember = giGame2.gm === giUser || !!giGame2.players[giUser];
                if (!giIsMember && !giIsAdmin) return res.status(403).type("text/plain").send("Not a member of this game");
                const playerList = Object.entries(giGame2.players).map(([p, s]) => {
                    const entered = activeGames.get(p) === giName ? "*" : "";
                    return `${p}:${s}${entered}`;
                }).join(",");
                let info = `name=${giName}|gm=${giGame2.gm}|system=${giGame2.system}|players=${playerList}|sheeturl=${giGame2.defaultSheet?.url || ""}|sheetprotect=${giGame2.defaultSheet?.protect || ""}`;
                if (activeGames.get(giUser) === giName) {
                    const giSessionEpoch = activeGameSessionEpochs.get(giUser) || 0;
                    if (giSessionEpoch) info += `|sessionepoch=${giSessionEpoch}`;
                    const giSessionSource = activeGameSessionSources.get(giUser) || "";
                    if (giSessionSource) info += `|sessionsource=${giSessionSource}`;
                }
                // Only GM and SL see broadcast routes
                if (giGame2.gm === giUser || giIsAdmin) {
                    const bcList = Object.entries(giGame2.broadcast).map(([from, tos]) => `${from}>${tos.join(",")}`).join(";");
                    info += `|broadcast=${bcList}`;
                }
                return res.type("text/plain").send(info);
            }
            case "GAMEBROADCAST": {
                const gbUser = loginUsername;  // loginUsername = session.username || naam (fallback)
                if (!gbUser) return res.status(401).type("text/plain").send("Login required");
                const gbRequestedGameName = String(req.query.name || req.query.gameName || "").trim().toLowerCase();
                let gbGameName = "";
                if (gbRequestedGameName) {
                    const requestedGame = games.get(gbRequestedGameName);
                    if (!requestedGame) return res.status(404).type("text/plain").send("Game not found");
                    if (requestedGame.gm !== gbUser) return res.status(403).type("text/plain").send("You are not GM of this game");
                    gbGameName = gbRequestedGameName;
                } else {
                    gbGameName = activeGames.get(gbUser) || "";
                    if (!gbGameName) {
                        return res.status(400).type("text/plain").send("Enter a game first");
                    }
                    if (games.get(gbGameName)?.gm !== gbUser) {
                        return res.status(403).type("text/plain").send("You are not GM of the active game");
                    }
                }
                const gbGame = games.get(gbGameName);
                if (!gbGame) return res.status(500).type("text/plain").send("Game data error");
                // Update activeGames so subsequent calls use the correct game
                setActiveGame(gbUser, gbGameName);
                let gbFromRaw = String(req.query.FROM ?? "").trim();
                let gbToRaw = String(req.query.TO ?? "").trim();
                const gbOnRaw = String(req.query.ON ?? "TRUE").trim().toUpperCase();
                // Handle "on"/"off" shorthand
                if (gbFromRaw.toUpperCase() === "ON" && !gbToRaw) {
                    // game broadcast on = all to all
                    gbFromRaw = "all"; gbToRaw = "all";
                } else if (gbFromRaw.toUpperCase() === "OFF" && !gbToRaw) {
                    // game broadcast off = clear all
                    gbGame.broadcast = {};
                    gbGame.broadcastInitialized = true;
                    saveGames();
                    syncGameBroadcastToSessionStore(gbGame, sessionStore);
                    console.log("[game] Broadcast routes cleared");
                    return res.type("text/plain").send(`Game broadcast (${gbGameName}): all routes cleared.`);
                }
                if (!gbFromRaw || !gbToRaw) return res.status(400).type("text/plain").send("Usage: game broadcast <from> <to> [on|off]");
                const gbOn = gbOnRaw !== "FALSE" && gbOnRaw !== "OFF";
                // Resolve "all" to list of game members, "gm" kept as literal
                const gbValidMembers = new Set<string>(Object.keys(gbGame.players).filter(p => gbGame.players[p] === "accepted"));
                gbValidMembers.add(gbGame.gm);
                const gbLoginToNaam = buildLoginToNaamMap(sessionStore);
                const resolveGameName = (n: string): string[] => {
                    const low = n.toLowerCase();
                    if (low === "all") return Array.from(gbValidMembers);
                    if (low === "gm") return [gbGame.gm];
                    // Check by login username (exact, case-insensitive)
                    for (const m of gbValidMembers) {
                        if (m.toLowerCase() === low) return [m];
                    }
                    // Fallback: check by display name (client may send session/character names)
                    // Normalize underscores to spaces for matching "Alice_Marsh" vs "Alice Marsh"
                    const lowNorm = low.replace(/_/g, ' ');
                    for (const m of gbValidMembers) {
                        const candidates = getDisplayNameCandidates(m, sessionStore, gbLoginToNaam);
                        if (candidates.some((candidate) => {
                            const dn = candidate.toLowerCase();
                            return dn === low || dn === lowNorm || dn.replace(/\s+/g, '_') === low;
                        })) return [m];
                    }
                    return [];
                };
                // Resolve a "+" separated list of names to broadcast key/names pairs.
                // Returns null if any part is unknown.
                const resolveGameParts = (raw: string): { key: string }[] | null => {
                    const parts = raw.split('+').map(p => p.trim()).filter(Boolean);
                    const result: { key: string }[] = [];
                    for (const part of parts) {
                        const partLow = part.toLowerCase();
                        if (partLow === "all" || partLow === "gm") {
                            result.push({ key: partLow });
                        } else {
                            const resolved = resolveGameName(part);
                            if (resolved.length === 0) return null;
                            result.push({ key: resolved[0] });
                        }
                    }
                    return result.length > 0 ? result : null;
                };
                const gbFromParts = resolveGameParts(gbFromRaw);
                const gbToParts = resolveGameParts(gbToRaw);
                if (!gbFromParts) return res.status(400).type("text/plain").send(`Unknown from: ${gbFromRaw}`);
                if (!gbToParts) return res.status(400).type("text/plain").send(`Unknown to: ${gbToRaw}`);
                if (gbOn) {
                    // Set up routes: each from-part -> each to-part
                    for (const fromPart of gbFromParts) {
                        if (!gbGame.broadcast[fromPart.key]) gbGame.broadcast[fromPart.key] = [];
                        for (const toPart of gbToParts) {
                            // Allow "all"→"all" and "gm"→"gm" — these are keywords, not self-routes.
                            // Only skip self-referential routes for specific usernames.
                            const isKeyword = (k: string) => k === "all" || k === "gm";
                            if (fromPart.key === toPart.key && !isKeyword(fromPart.key)) continue;
                            if (!gbGame.broadcast[fromPart.key].includes(toPart.key)) {
                                gbGame.broadcast[fromPart.key].push(toPart.key);
                            }
                        }
                    }
                } else {
                    // Remove routes
                    for (const fromPart of gbFromParts) {
                        if (!gbGame.broadcast[fromPart.key]) continue;
                        for (const toPart of gbToParts) {
                            const idx = gbGame.broadcast[fromPart.key].indexOf(toPart.key);
                            if (idx !== -1) gbGame.broadcast[fromPart.key].splice(idx, 1);
                        }
                        if (gbGame.broadcast[fromPart.key].length === 0) delete gbGame.broadcast[fromPart.key];
                    }
                }
                gbGame.broadcastInitialized = true;
                saveGames();
                // Sync game.broadcast rules to sessionStore so broadcastPayload() delivers rolls
                // using display names — limited to this game's members only.
                syncGameBroadcastToSessionStore(gbGame, sessionStore);
                const action = gbOn ? "ON" : "OFF";
                console.log("[game] Broadcast updated");
                return res.type("text/plain").send(`Game broadcast (${gbGameName}): ${gbFromRaw} -> ${gbToRaw} ${action}`);
            }

            case "GAMESETSHEET": {
                const gssUser = req.session?.username;
                if (!gssUser) return res.status(401).type("text/plain").send("Login required");
                const gssGameName = activeGames.get(gssUser);
                if (!gssGameName) return res.status(400).type("text/plain").send("Enter a game first");
                const gssGame = games.get(gssGameName);
                if (!gssGame || gssGame.gm !== gssUser) return res.status(403).type("text/plain").send("You are not GM of the active game");
                const gssUrl = String(req.query.sheeturl || "").trim();
                const gssProtect = String(req.query.sheetprotect || "").trim();
                if (!gssUrl) {
                    // Clear default sheet
                    delete gssGame.defaultSheet;
                    saveGames();
                    console.log("[game] Default sheet cleared");
                    return res.type("text/plain").send(`Default sheet cleared for '${gssGameName}'.`);
                }
                gssGame.defaultSheet = { url: gssUrl, protect: gssProtect };
                saveGames();
                console.log("[game] Default sheet set");
                return res.type("text/plain").send(`Default sheet set for '${gssGameName}'.`);
            }

            default:
                return res.status(501).type("text/plain").send(`Unsupported kom=${kom}`);
        }
    });
    return router;
}
function computeAjaxStatus(sessionStore, id, options = {}) {
    const includeOk = options.includeOk ?? false;
    const pending = sessionStore.getPendingCount(id);
    const lastResponseAt = sessionStore.getLastResponseAt(id);
    const elapsedSeconds = Math.max(1, Math.floor((Date.now() - lastResponseAt) / 1000) + 1);
    let metric = Math.log(elapsedSeconds) * 10;
    if (!Number.isFinite(metric) || metric < 0) {
        metric = 0;
    }
    if (metric >= 100) {
        metric = 99;
    }
    metric = Math.round(metric);
    if (metric > 9999) {
        metric = 9999;
    }
    const prefix = includeOk ? "OK<BR>" : "";
    return `${prefix}${pending}#${metric}`;
}
function maybeRecordTokenSnapshot(store, rawMessage, sender, targetRaw) {
    const match = rawMessage.match(TOKEN_REGEX);
    if (!match)
        return;
    const startType = match[1]?.toLowerCase();
    const endType = match[3]?.toLowerCase();
    if (!startType || startType !== endType)
        return;
    store.record({
        sender,
        targets: [targetRaw],
        type: startType,
        payload: rawMessage,
    });
}

/**
 * Parse a human-readable quota limit string like "10GB", "500MB", "1TB" into bytes.
 * Also accepts raw byte counts as plain numbers.
 */
function parseQuotaLimit(input) {
    const s = input.trim().toUpperCase();
    const match = s.match(/^(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)?$/);
    if (!match) return null;
    const num = parseFloat(match[1]);
    if (isNaN(num) || num < 0) return null;
    const unit = match[2] || "B";
    const multipliers = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
    return Math.round(num * multipliers[unit]);
}

/**
 * Format bytes as a human-readable string.
 */
function formatBytes(bytes) {
    if (bytes >= 1024 ** 4) return (bytes / 1024 ** 4).toFixed(1) + " TB";
    if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + " GB";
    if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MB";
    if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
    return bytes + " B";
}

/**
 * Get quota for a user in bytes. Defaults to 10GB if not set.
 */
function getUserQuota(username) {
    const user = users.get(username);
    return user?.quotaBytes ?? webdavService_1.DEFAULT_QUOTA;
}

/**
 * Verify user credentials (for WebDAV Basic auth)
 * Returns { username, displayName, isSL } where isSL acts as admin flag (SL or GM)
 */
async function verifyUserCredentials(username: string, password: string): Promise<{ username: string; displayName: string; isSL: boolean } | null> {
    const user = users.get(username);
    if (!user) return null;
    if (!await bcrypt.compare(password, user.passwordHash)) return null;
    return { username: user.username, displayName: user.displayName, isSL: user.isSL || user.isGM };
}

/**
 * Get all registered usernames (for WebDAV filesystem listing)
 */
function getRegisteredUsers(): string[] {
    return Array.from(users.keys());
}

function findUserByIdentity(value: string): any | null {
    const wanted = String(value || "").trim().toLowerCase();
    if (!wanted) return null;
    const direct = users.get(value);
    if (direct) return direct;
    for (const user of users.values()) {
        if (String(user?.username || "").trim().toLowerCase() === wanted) return user;
        if (String(user?.displayName || "").trim().toLowerCase() === wanted) return user;
    }
    return null;
}

function isAdminUsername(username: string): boolean {
    const user = findUserByIdentity(String(username || ""));
    return !!(user && (user.isSL === true || user.isGM === true));
}

function isSlUsername(username: string): boolean {
    const user = findUserByIdentity(String(username || ""));
    return !!(user && user.isSL === true);
}

function isKeeperUsername(username: string): boolean {
    const value = String(username || "").trim();
    if (!value) return false;
    if (isAdminUsername(value)) return true;
    const user = findUserByIdentity(value);
    const loginUsername = String(user?.username || value).trim();
    return isActiveGameGm(loginUsername);
}

function canKeeperReadUserDiagnostics(keeperUsername: string, subjectUsername: string): boolean {
    if (isAdminUsername(keeperUsername)) return true;
    const keeper = findUserByIdentity(String(keeperUsername || ""));
    const keeperLogin = String(keeper?.username || keeperUsername || "").trim();
    const activeGame = getActiveGmGame(keeperLogin);
    if (!activeGame) return false;
    const subject = findUserByIdentity(String(subjectUsername || ""));
    const subjectLogin = String(subject?.username || subjectUsername || "").trim();
    return subjectLogin === activeGame.game.gm || activeGame.game.players[subjectLogin] === "accepted";
}

export { createTerningRouter, verifyUserCredentials, getRegisteredUsers, getUserQuota, getUserGroups, getPrimaryGroup, getActiveGameContext, getGameSessionSwitchDiagnostics, isAdminUsername, isSlUsername, isKeeperUsername, canKeeperReadUserDiagnostics, getRecentUserOperationAgeMs, RECENT_USER_OPERATION_WINDOW_MS };
