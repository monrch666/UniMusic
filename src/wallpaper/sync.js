/*
 * KineticSync вЂ” the playback clock and lyric-sync core.
 *
 * Ported from nullyrics (MIT) `src/player/clockEstimator.js` and
 * `src/main.js` updatePlaybackClock / getProjectedPlaybackPosition.
 *
 * Why: Wallpaper Engine sends the playback position rarely (often every 4-5 s) and each report can
 * be a little off. The original kinetic clock treated every report as "the player reports floored
 * whole seconds" and kept an accumulated `kCur`/`snapBias` correction that was re-applied on every
 * seek; that made lyrics run early/late by up to ~1.4 s and slowly crawl back, and it never settled
 * on players that report exact positions (Spotify, UniMusic, YouTube, ...). This clock measures the
 * drift of a report against the clock it is correcting, keeps one early outlier from moving it,
 * eases every correction in (slew rate 0.2 ms/ms, so the lyrics never jump and never run backwards)
 * and only treats a big jump as a seek (a seek back is confirmed by a second agreeing report).
 *
 * Self-contained classic script; also loads in Node for the simulation tests.
 */
(function (root) {
    'use strict';

    const CLOCK_WINDOW_SIZE = 6;
    const CLOCK_SLEW_RATE = 0.2;
    // a report further off than this from the clock is a seek (or a new song), not report noise
    const SEEK_DETECT_MS = 1500;
    // a report this far behind may be a stale report or a small seek back: needs a second report
    const SEEK_CONFIRM_MS = 4000;
    const MAX_REPORT_AGE_MS = 3000;
    const TRACK_SWITCH_HOLD_MS = 1500;
    // how early the lyrics are shown relative to the reported playback position (nullyrics uses
    // 400 ms for the Wallpaper Engine source; the user can trim it with the lyrics offset slider)
    const DEFAULT_LEAD_MS = 400;
    const MAX_POSITION_MS = 24 * 60 * 60 * 1000;
    // the same position re-sent within this window is a stale repeat, not a new report
    const DUPLICATE_WINDOW_MS = 900;
    const DUPLICATE_POSITION_MS = 25;

    const clock = (function () {
        if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
            return function () { return performance.now(); };
        }
        return function () { return Date.now(); };
    })();

    function finite(value) {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? numeric : null;
    }

    function clamp(value, min, max) {
        let out = value;
        if (Number.isFinite(min)) out = Math.max(min, out);
        if (Number.isFinite(max)) out = Math.min(max, out);
        return out;
    }

    // clamp a position to [0, duration] (duration is 0 while unknown)
    function clampPosition(positionMs, durationMs) {
        const position = Math.max(0, Number(positionMs) || 0);
        const duration = Number(durationMs) || 0;
        if (!duration || duration <= 0) return position;
        return Math.min(position, duration);
    }

    // how much of a pending correction has been eased in after elapsedMs of playback
    function appliedSlew(slewMs, elapsedMs) {
        const pending = Number(slewMs) || 0;
        if (!pending || elapsedMs <= 0) return 0;
        const reach = elapsedMs * CLOCK_SLEW_RATE;
        return pending > 0 ? Math.min(pending, reach) : Math.max(pending, -reach);
    }

    // Wallpaper Engine's media timeline property is in seconds (the specific timeline listener is
    // documented that way and nullyrics forces it too); `positionMs`/`durationMs` are explicit.
    function readSeconds(value) {
        const numeric = finite(value);
        if (numeric === null || numeric < 0) return null;
        return numeric * 1000;
    }

    function normalizeText(value) {
        return String(value == null ? '' : value).trim().toLowerCase();
    }

    function buildTrackId(meta) {
        const title = normalizeText(meta.title);
        const artist = normalizeText(meta.artist);
        if (!title && !artist) return '';
        return artist + '::' + title;
    }

    function create(options) {
        const settings = options || {};
        const state = {
            trackId: '',
            title: '',
            artist: '',
            album: '',
            durationMs: 0,
            positionMs: 0,
            isPlaying: false,
            playbackKnown: false,
            mediaEnabled: true,
            receivedAt: 0,
            slewMs: 0
        };

        let lastTimestamp = clock();
        let samples = [];
        let correction = 0;
        let pendingBacktrack = null;
        let trackSwitchHoldUntil = 0;
        // after a song change the first timeline report is a fresh anchor, not drift: adopt it as is
        let baseReportPending = false;
        let lastReportKey = '';
        let lastTimelineAt = 0;
        let lastTimelinePositionMs = null;
        let leadMs = Number.isFinite(settings.leadMs) ? settings.leadMs : DEFAULT_LEAD_MS;
        let manualOffsetMs = Number.isFinite(settings.manualOffsetMs) ? settings.manualOffsetMs : 0;
        let nudgeSec = 0;
        let autoSec = 0;
        let reports = 0;
        let lastRule = '';
        let lastDriftMs = 0;
        const counters = { tracked: 0, seeks: 0, jumps: 0, held: 0, trackSwitches: 0, pauses: 0 };

        function resetEstimator() {
            samples = [];
            correction = 0;
            pendingBacktrack = null;
        }

        function addDrift(driftMs) {
            samples.push(driftMs + correction);
            if (samples.length > CLOCK_WINDOW_SIZE) samples.shift();
            const sorted = samples.slice().sort((left, right) => left - right);
            // second-highest offset: close to the freshest report, but one early outlier can't move it
            const target = sorted.length >= 3 ? sorted[sorted.length - 2] : sorted[sorted.length - 1];
            const delta = target - correction;
            correction = target;
            return delta;
        }

        function remainingSlew(nowMs) {
            if (!state.isPlaying || !state.slewMs) return 0;
            const elapsed = Math.max(0, nowMs - lastTimestamp);
            return state.slewMs - appliedSlew(state.slewMs, elapsed);
        }

        // position the clock is at right now (pending correction included)
        function projectedMs(nowMs) {
            const timestamp = Number.isFinite(nowMs) ? nowMs : clock();
            if (!state.isPlaying) return clampPosition(state.positionMs, state.durationMs);
            const elapsed = Math.max(0, timestamp - lastTimestamp);
            return clampPosition(
                state.positionMs + elapsed + appliedSlew(state.slewMs, elapsed),
                state.durationMs
            );
        }

        // the position the lyrics are drawn at: WE media timing is a touch behind, plus user offsets
        function positionSec(nowMs) {
            if (!reports) return 0;
            const timestamp = Number.isFinite(nowMs) ? nowMs : clock();
            return (projectedMs(timestamp) + leadMs + manualOffsetMs) / 1000 + nudgeSec + autoSec;
        }

        function setTrack(meta) {
            const next = meta || {};
            const trackId = buildTrackId(next);
            if (!trackId) return { changed: false };

            const previousTrackId = state.trackId;
            const changed = previousTrackId !== trackId;
            state.title = next.title == null ? state.title : String(next.title);
            state.artist = next.artist == null ? state.artist : String(next.artist);
            state.album = next.album == null ? state.album : String(next.album);
            state.trackId = trackId;
            if (Number.isFinite(next.durationMs) && next.durationMs > 0) {
                state.durationMs = next.durationMs;
            }
            if (!changed) return { changed: false };

            const nowMs = clock();
            if (previousTrackId) {
                // a real song change: drop the old song's clock, the first new timeline report will
                // settle the position (Wallpaper Engine can send the next song's timeline first)
                const recentTimeline = lastTimelinePositionMs !== null
                    && nowMs - lastTimelineAt < 2500
                    && lastTimelinePositionMs < 15000;
                state.positionMs = recentTimeline ? lastTimelinePositionMs : 0;
                state.slewMs = 0;
                lastTimestamp = nowMs;
                lastTimelinePositionMs = null;
                lastReportKey = '';
                baseReportPending = true;
                resetEstimator();
                trackSwitchHoldUntil = nowMs + TRACK_SWITCH_HOLD_MS;
                counters.trackSwitches++;
                lastRule = 'track switched';
            } else {
                lastTimestamp = nowMs;
                resetEstimator();
                lastRule = 'track detected';
            }
            return { changed: true };
        }

        function updateState(nowMs, nextPositionMs, rule) {
            state.positionMs = clampPosition(nextPositionMs, state.durationMs);
            state.receivedAt = nowMs;
            lastTimestamp = nowMs;
            reports++;
            lastRule = rule;
        }

        function reportTimeline(payload) {
            const data = payload || {};
            const nowMs = Number.isFinite(data.receivedAt) ? data.receivedAt : clock();

            let positionMs = Number.isFinite(data.positionMs)
                ? Math.max(0, data.positionMs)
                : readSeconds(data.position);
            if (positionMs === null || !Number.isFinite(positionMs) || positionMs > MAX_POSITION_MS) {
                return false;
            }
            const durationMs = Number.isFinite(data.durationMs)
                ? data.durationMs
                : readSeconds(data.duration);
            if (Number.isFinite(durationMs) && durationMs > 0 && durationMs <= MAX_POSITION_MS) {
                state.durationMs = durationMs;
            }

            // stale repeat of the same position (some players re-send it), not a new report
            if (
                state.isPlaying && lastTimelinePositionMs !== null
                && Math.abs(positionMs - lastTimelinePositionMs) <= DUPLICATE_POSITION_MS
                && nowMs - lastTimelineAt < DUPLICATE_WINDOW_MS
            ) {
                lastTimelineAt = nowMs;
                return false;
            }

            const reportKey = [positionMs, state.durationMs, state.isPlaying].join('|');
            if (reportKey === lastReportKey) return false;
            lastReportKey = reportKey;
            const previousTimelinePositionMs = lastTimelinePositionMs;
            lastTimelinePositionMs = positionMs;
            lastTimelineAt = nowMs;

            // a position that keeps moving while the playback listener said nothing means "playing"
            if (
                !state.playbackKnown && !state.isPlaying
                && previousTimelinePositionMs !== null
                && positionMs > previousTimelinePositionMs + 50
            ) {
                state.isPlaying = true;
            }

            if (!state.isPlaying) {
                updateState(nowMs, positionMs, 'paused report');
                state.slewMs = 0;
                baseReportPending = false;
                resetEstimator();
                return true;
            }

            if (!lastTimestamp) lastTimestamp = nowMs;
            // a report's position is as of when it was received; carry it forward by its age
            const reportAgeMs = Math.max(0, Math.min(MAX_REPORT_AGE_MS, nowMs - (Number(data.receivedAt) || nowMs)));
            const reportedPositionMs = clampPosition(positionMs + reportAgeMs, state.durationMs);
            const projectedPositionMs = projectedMs(nowMs);
            // a fresh song has no usable previous clock: the first report defines the new position
            if (baseReportPending) {
                baseReportPending = false;
                state.slewMs = 0;
                resetEstimator();
                updateState(nowMs, reportedPositionMs, 'new song position');
                return true;
            }
            const pendingSlew = remainingSlew(nowMs);
            const driftMs = reportedPositionMs - (projectedPositionMs + pendingSlew);
            lastDriftMs = driftMs;

            if (Math.abs(driftMs) <= SEEK_DETECT_MS) {
                // report noise: correct by a robust statistic of the recent reports, eased in
                const delta = addDrift(driftMs);
                state.slewMs = pendingSlew + delta;
                updateState(nowMs, projectedPositionMs, 'tracked');
                counters.tracked++;
                return true;
            }

            if (driftMs < 0 && Math.abs(driftMs) < SEEK_CONFIRM_MS) {
                // a few seconds behind: a stale report or a small seek back. Only a second report
                // that agrees moves the lyrics back, so one stale position cannot make them jump.
                const confirmed = pendingBacktrack
                    && Math.abs(driftMs - pendingBacktrack.driftMs) <= 1000
                    && nowMs - pendingBacktrack.at < 6000;
                if (confirmed) {
                    updateState(nowMs, reportedPositionMs, 'seek back (confirmed)');
                    resetEstimator();
                    state.slewMs = 0;
                    counters.seeks++;
                } else {
                    pendingBacktrack = { driftMs: driftMs, at: nowMs };
                    state.slewMs = pendingSlew;
                    updateState(nowMs, projectedPositionMs, 'held (possible seek back)');
                    counters.held++;
                }
                return true;
            }

            // big jump: a seek or the next song
            updateState(nowMs, reportedPositionMs, 'jump (seek)');
            resetEstimator();
            state.slewMs = 0;
            counters.jumps++;
            if (reportedPositionMs < 2500 && projectedPositionMs > 8000) {
                // a jump back to the very start may be the next song arriving before its title
                trackSwitchHoldUntil = nowMs + TRACK_SWITCH_HOLD_MS;
                counters.trackSwitches++;
            }
            return true;
        }

        function reportPlayback(payload) {
            const data = payload || {};
            const nextPlaying = Boolean(data.isPlaying);
            const nowMs = Number.isFinite(data.receivedAt) ? data.receivedAt : clock();
            state.playbackKnown = true;
            if (nextPlaying === state.isPlaying) return false;
            if (!nextPlaying) {
                // freeze where the clock is, so the lyrics stay on the line that was sung
                state.positionMs = projectedMs(nowMs);
                state.slewMs = 0;
                state.isPlaying = false;
                lastTimestamp = nowMs;
                state.receivedAt = nowMs;
                resetEstimator();
                counters.pauses++;
                lastRule = 'paused';
            } else {
                state.isPlaying = true;
                state.slewMs = 0;
                lastTimestamp = nowMs;
                state.receivedAt = nowMs;
                resetEstimator();
                lastRule = 'playing';
            }
            reports++;
            return true;
        }

        function reportStatus(payload) {
            const data = payload || {};
            if (typeof data.enabled === 'boolean') {
                state.mediaEnabled = data.enabled;
                if (!data.enabled) {
                    state.isPlaying = false;
                    state.playbackKnown = true;
                    state.slewMs = 0;
                    lastTimestamp = clock();
                }
            }
            return state.mediaEnabled;
        }

        function setLeadMs(value) {
            const numeric = finite(value);
            if (numeric !== null) leadMs = Math.max(-1000, Math.min(3000, numeric));
        }

        function setManualOffsetMs(value) {
            const numeric = finite(value);
            if (numeric !== null) manualOffsetMs = Math.max(-10000, Math.min(10000, numeric));
        }

        function setNudgeSec(value) {
            const numeric = finite(value);
            if (numeric !== null) nudgeSec = numeric;
        }

        function setAutoSec(value) {
            const numeric = finite(value);
            if (numeric !== null) autoSec = numeric;
        }

        function isTrackSwitching(nowMs) {
            const timestamp = Number.isFinite(nowMs) ? nowMs : clock();
            return timestamp < trackSwitchHoldUntil;
        }

        function getDebug(nowMs) {
            const timestamp = Number.isFinite(nowMs) ? nowMs : clock();
            return {
                trackId: state.trackId,
                title: state.title,
                artist: state.artist,
                playing: state.isPlaying,
                mediaEnabled: state.mediaEnabled,
                durationMs: state.durationMs,
                positionMs: projectedMs(timestamp),
                positionSec: positionSec(timestamp),
                leadMs: leadMs,
                manualOffsetMs: manualOffsetMs,
                nudgeSec: nudgeSec,
                slewMs: remainingSlew(timestamp),
                correctionMs: correction,
                samples: samples.slice(),
                pendingBacktrack: pendingBacktrack ? pendingBacktrack.driftMs : null,
                trackSwitching: isTrackSwitching(timestamp),
                reports: reports,
                counters: Object.assign({}, counters),
                lastRule: lastRule,
                lastDriftMs: lastDriftMs
            };
        }

        function hasReports() {
            return reports > 0;
        }

        return {
            setTrack: setTrack,
            reportTimeline: reportTimeline,
            reportPlayback: reportPlayback,
            reportStatus: reportStatus,
            setLeadMs: setLeadMs,
            setManualOffsetMs: setManualOffsetMs,
            setNudgeSec: setNudgeSec,
            setAutoSec: setAutoSec,
            positionMs: projectedMs,
            positionSec: positionSec,
            isPlaying: function () { return state.isPlaying; },
            isTrackSwitching: isTrackSwitching,
            hasReports: hasReports,
            getDebug: getDebug,
            getTrack: function () {
                return { trackId: state.trackId, title: state.title, artist: state.artist, album: state.album, durationMs: state.durationMs };
            }
        };
    }

    const api = {
        create: create,
        appliedSlew: appliedSlew,
        readSeconds: readSeconds,
        DEFAULT_LEAD_MS: DEFAULT_LEAD_MS,
        CLOCK_WINDOW_SIZE: CLOCK_WINDOW_SIZE,
        CLOCK_SLEW_RATE: CLOCK_SLEW_RATE,
        SEEK_DETECT_MS: SEEK_DETECT_MS,
        MAX_REPORT_AGE_MS: MAX_REPORT_AGE_MS
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.KineticSync = api;
})(typeof window !== 'undefined' ? window : globalThis);


