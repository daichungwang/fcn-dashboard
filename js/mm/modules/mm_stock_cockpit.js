/* ==========================================================================
   MM × M1 × M2 × M6 Integration — C1 Single Stock Cockpit / v5 L4 Professional Evidence + Forecast Fair Price
   File: js/mm/modules/mm_stock_cockpit.js

   Goal:
   - MM is display / decision aggregation only.
   - No heavy model logic.
   - Do not modify M1 / M7 / runtime pipeline.
   - Render C1 with L0~L4:
     L0 Stock identity + price strip + price chart
     L1 Visual decision engine
     L2 M2 risk breakdown
     L3 M7 valuation / trend
     L4 M1 score + CC source

   Expected DOM from mm/engine_progress_dashboard.html:
   - #c1-stock-cockpit
   - #mm-c1-symbol-fallback
   - #mm-c1-search-fallback
   ========================================================================== */

(function () {
  "use strict";

  const DEFAULT_SYMBOL = "NVDA";

  const PATHS = {
    marketRuntime: "/fcn-dashboard/data/market_runtime.json",
    pool30: "/fcn-dashboard/data/pool30.json",
    m1Universe: "/fcn-dashboard/data/m1/universe_150.json",
    m1Candidate: "/fcn-dashboard/data/m1/m1_candidate_80.json",
    m1Scores: "/fcn-dashboard/data/m1/m1_scores.json",
    m1Competitive: "/fcn-dashboard/data/m1/m1_competitive.json",
    epsHistory: "/fcn-dashboard/data/m1/eps_history_ai.json",
    m7Scores: "/fcn-dashboard/data/m7_sandbox/m7_v2_scores.json",
    m2Exposure: "/fcn-dashboard/data/m7/m2_stock_exposure.json",
    fcnPool: "/fcn-dashboard/data/fcn_pool.json",
    profileAll: "/fcn-dashboard/data/m1/m1_stock_profile_all.json",
    profileDeep: "/fcn-dashboard/data/m1/m1_stock_profile.json",
    m6Forecast: "/fcn-dashboard/data/m6/price_forecast_debug.json"
  };

  const STATE = {
    initialized: false,
    activeSymbol: DEFAULT_SYMBOL,
    data: {},
    stocks: []
  };

  /* -----------------------------
     Basic helpers
  ----------------------------- */

  function $(id) {
    return document.getElementById(id);
  }

  function safeNum(v, fallback = null) {
    if (v === null || v === undefined || v === "") return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtNum(v, digits = 2, dash = "--") {
    const n = safeNum(v);
    if (n === null) return dash;
    return n.toLocaleString(undefined, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function fmtPct(v, digits = 1, dash = "--") {
    const n = safeNum(v);
    if (n === null) return dash;
    const value = Math.abs(n) <= 1 ? n * 100 : n;
    return `${value.toFixed(digits)}%`;
  }

  /*
     Runtime normalization rule:
     - General ratios such as CC coverage still use fmtPct().
     - Market returns use percent-points internally for display.
     - ret_1d sometimes arrives as -0.56 meaning -0.56%, not -56%.
     - If previous close exists, 1D return is recalculated from price / previous close.
  */
  function normalizeReturnPct(rawValue, runtime = {}, period = "") {
    const raw = safeNum(rawValue);
    const price = firstNum(
      runtime.price,
      runtime.last_price,
      runtime.close,
      runtime.current_price,
      runtime.price_now
    );

    if (period === "1d" && price !== null) {
      const prevClose = firstNum(
        runtime.previous_close,
        runtime.prev_close,
        runtime.prior_close,
        runtime.yesterday_close,
        runtime.last_close,
        runtime.price_ref_d1
      );
      if (prevClose && prevClose > 0) {
        return ((price - prevClose) / prevClose) * 100;
      }
    }

    if (raw === null) return null;

    const abs = Math.abs(raw);

    // Very small values are normally decimal returns: 0.0129 => 1.29%.
    if (abs <= 0.25) return raw * 100;

    // Values between 0.25 and 3 are usually percent-points in this runtime:
    // -0.561 means -0.561%, not -56.1%.
    if (abs <= 3) return raw;

    // Values like 12.9 / 73.3 are already percent-points.
    return raw;
  }

  function fmtReturnPct(v, runtime = {}, period = "", digits = 1, dash = "--") {
    const n = normalizeReturnPct(v, runtime, period);
    if (n === null) return dash;
    return `${n.toFixed(digits)}%`;
  }

  function fmtPctPoint(v, digits = 1, dash = "--") {
    const n = safeNum(v);
    if (n === null) return dash;
    return `${n.toFixed(digits)}%`;
  }

  function clamp(n, min, max) {
    const x = safeNum(n, min);
    return Math.max(min, Math.min(max, x));
  }

  function esc(v) {
    return String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function normalizeSymbol(v) {
    return String(v || "").trim().toUpperCase();
  }

  function objectLooksLikeStock(v) {
    return !!(
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (
        v.symbol || v.ticker || v.underlying ||
        v.price || v.last_price || v.close || v.current_price ||
        v.m1_score || v.m7_score || v.m7_v2_score ||
        v.valuation_score || v.trend_score
      )
    );
  }

  function collectStockObjects(raw, out = [], depth = 0, parentKey = "") {
    if (!raw || depth > 5) return out;

    if (Array.isArray(raw)) {
      raw.forEach(v => collectStockObjects(v, out, depth + 1, parentKey));
      return out;
    }

    if (typeof raw !== "object") return out;

    if (objectLooksLikeStock(raw)) {
      const s = raw.symbol || raw.ticker || raw.underlying || parentKey;
      out.push({ symbol: s, ...raw });
    }

    Object.entries(raw).forEach(([k, v]) => {
      if (!v || typeof v !== "object") return;

      if (Array.isArray(v)) {
        v.forEach(item => collectStockObjects(item, out, depth + 1, k));
      } else {
        const keyIsSymbol = /^[A-Z0-9.\-]{1,8}$/.test(String(k).toUpperCase());
        if (keyIsSymbol && objectLooksLikeStock(v)) {
          out.push({ symbol: v.symbol || v.ticker || k, ...v });
        } else {
          collectStockObjects(v, out, depth + 1, k);
        }
      }
    });

    return out;
  }

  function asArray(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.data)) return raw.data;
    if (Array.isArray(raw.items)) return raw.items;
    if (Array.isArray(raw.stocks)) return raw.stocks;
    if (Array.isArray(raw.results)) return raw.results;
    if (Array.isArray(raw.scores)) return raw.scores;
    if (Array.isArray(raw.rows)) return raw.rows;
    if (raw.data && typeof raw.data === "object") {
      const nested = asArray(raw.data);
      if (nested.length) return nested;
    }
    return collectStockObjects(raw);
  }

  function bySymbol(raw, symbol) {
    const sym = normalizeSymbol(symbol);
    if (!raw) return null;

    if (Array.isArray(raw)) {
      return raw.find(x => normalizeSymbol(x.symbol || x.ticker || x.underlying) === sym) || null;
    }

    if (raw[sym]) {
      if (raw[sym] && typeof raw[sym] === "object") {
        return { symbol: sym, ...raw[sym] };
      }
      return { symbol: sym, value: raw[sym] };
    }

    if (raw.data && raw.data[sym]) {
      return { symbol: sym, ...raw.data[sym] };
    }
    if (raw.stocks && raw.stocks[sym]) {
      return { symbol: sym, ...raw.stocks[sym] };
    }
    if (raw.scores && raw.scores[sym]) {
      return { symbol: sym, ...raw.scores[sym] };
    }

    const arr = asArray(raw);
    return arr.find(x => normalizeSymbol(x.symbol || x.ticker || x.underlying) === sym) || null;
  }

  async function fetchJson(path) {
    try {
      const res = await fetch(path, { cache: "no-store" });
      if (!res.ok) {
        console.warn("[MMStockCockpit] JSON load failed", res.status, path);
        return null;
      }
      return await res.json();
    } catch (e) {
      console.warn("[MMStockCockpit] JSON load error", path, e);
      return null;
    }
  }

  async function loadData() {
    const existing = window.MM_DASHBOARD_DATA || window.mmDashboardData || window.MM_STATE || {};

    const fetched = {};
    await Promise.all(Object.entries(PATHS).map(async ([key, path]) => {
      fetched[key] = existing[key] || existing[path] || await fetchJson(path);
    }));

    STATE.data = { ...existing, ...fetched };
    STATE.stocks = buildSymbolList(STATE.data);
  }

  function buildSymbolList(data) {
    const symbols = new Set();

    [
      data.marketRuntime,
      data.pool30,
      data.m1Universe,
      data.m1Candidate,
      data.m1Scores,
      data.m1Competitive,
      data.m7Scores,
      data.m2Exposure,
      data.profileAll,
      data.profileDeep,
      data.m6Forecast
    ].forEach(src => {
      asArray(src).forEach(x => {
        const s = normalizeSymbol(x.symbol || x.ticker);
        if (s) symbols.add(s);
      });
    });

    symbols.add(DEFAULT_SYMBOL);
    return Array.from(symbols).sort();
  }

  /* -----------------------------
     Data adapters
  ----------------------------- */

  function getRuntime(symbol) {
    const r = bySymbol(STATE.data.marketRuntime, symbol);
    return r || {};
  }

  function getM7(symbol) {
    const raw = STATE.data.m7Scores;
    const item = bySymbol(raw, symbol);
    return item || {};
  }

  function getM6(symbol) {
    const raw = STATE.data.m6Forecast;
    const sym = normalizeSymbol(symbol);
    if (!raw) return null;

    const rows = Array.isArray(raw.data)
      ? raw.data
      : Array.isArray(raw.rows)
      ? raw.rows
      : asArray(raw);

    return rows.find(x => normalizeSymbol(x.symbol || x.ticker || x.underlying) === sym) || null;
  }

  function getM1(symbol) {
    const sym = normalizeSymbol(symbol);

    // Priority source:
    // data/m1/m1_scores.json is the official normalized M1 output.
    // It is produced by scripts/build_m1_scores.py and aligned with m1_test.html:
    // M1_raw = 0.45*C2P + 0.30*CC + 0.25*M7n
    // M1_score = M1_raw / max(M1_raw) * 10
    const m1ScoreRow = bySymbol(STATE.data.m1Scores, sym) || {};

    const comp = bySymbol(STATE.data.m1Competitive, sym) || {};
    const cand = bySymbol(STATE.data.m1Candidate, sym) || {};
    const uni = bySymbol(STATE.data.m1Universe, sym) || {};
    const pool = bySymbol(STATE.data.pool30, sym) || {};

    const inCandidate = !!Object.keys(cand).length || !!Object.keys(m1ScoreRow).length;
    const inUniverse = !!Object.keys(uni).length;
    const inPool30 = !!Object.keys(pool).length || Boolean(m1ScoreRow.in_pool30);

    const merged = {
      ...uni,
      ...cand,
      ...comp,
      ...pool,
      ...m1ScoreRow
    };

    return {
      ...merged,
      symbol: sym,
      in_universe: inUniverse,
      in_candidate: inCandidate,
      in_pool30: inPool30,

      // Official M1 score first.
      m1_score: firstNum(
        m1ScoreRow.M1_score,
        m1ScoreRow.m1_score,
        m1ScoreRow.score,

        pool.M1_score,
        comp.M1_score,
        cand.M1_score,
        uni.M1_score,

        pool.m1_score,
        comp.m1_score,
        cand.m1_score,
        uni.m1_score,

        pool.m1_competitive_score,
        comp.m1_competitive_score,
        cand.m1_competitive_score,
        uni.m1_competitive_score,

        pool.m1_final_score,
        comp.m1_final_score,
        cand.m1_final_score,
        uni.m1_final_score,

        pool.final_score,
        comp.final_score,
        cand.final_score,
        uni.final_score,

        pool.total_score,
        comp.total_score,
        cand.total_score,
        uni.total_score,

        pool.competitive_score,
        comp.competitive_score,
        cand.competitive_score,
        uni.competitive_score,

        pool.score,
        comp.score,
        cand.score,
        uni.score
      ),

      raw_m1_score: firstNum(
        m1ScoreRow.raw_m1_score,
        m1ScoreRow.M1_raw,
        m1ScoreRow.m1_raw,
        pool.raw_m1_score,
        comp.raw_m1_score,
        cand.raw_m1_score,
        uni.raw_m1_score
      ),

      m1_source: Object.keys(m1ScoreRow).length ? "m1_scores" :
                 Object.keys(pool).length ? "pool30" :
                 Object.keys(comp).length ? "m1_competitive" :
                 Object.keys(cand).length ? "candidate" :
                 Object.keys(uni).length ? "universe" : "missing",

      category:
        m1ScoreRow.category ||
        pool.category ||
        comp.category ||
        cand.category ||
        uni.category ||
        "",

      category_sub:
        m1ScoreRow.category_sub ||
        m1ScoreRow.subsector ||
        pool.category_sub ||
        comp.category_sub ||
        cand.category_sub ||
        uni.category_sub ||
        pool.subsector ||
        comp.subsector ||
        cand.subsector ||
        uni.subsector ||
        "",

      filter_result:
        m1ScoreRow.filter_result ||
        pool.filter_result ||
        comp.filter_result ||
        cand.filter_result ||
        uni.filter_result ||
        "",

      rank: firstNum(
        m1ScoreRow.rank,
        pool.rank,
        comp.rank,
        cand.rank,
        uni.rank
      ),

      breakdown:
        m1ScoreRow.breakdown ||
        pool.breakdown ||
        comp.breakdown ||
        cand.breakdown ||
        uni.breakdown ||
        {},

      ai_recommend: Boolean(
        m1ScoreRow.ai_recommend ||
        pool.ai_recommend ||
        comp.ai_recommend ||
        cand.ai_recommend ||
        String(
          m1ScoreRow.filter_result ||
          pool.filter_result ||
          comp.filter_result ||
          cand.filter_result ||
          ""
        ).toUpperCase().includes("STRONG") ||
        String(
          m1ScoreRow.filter_result ||
          pool.filter_result ||
          comp.filter_result ||
          cand.filter_result ||
          ""
        ).toUpperCase().includes("PASS") ||
        String(
          m1ScoreRow.filter_result ||
          pool.filter_result ||
          comp.filter_result ||
          cand.filter_result ||
          ""
        ).toUpperCase().includes("AI")
      )
    };
  }

  function getProfile(symbol) {
    return bySymbol(STATE.data.profileDeep, symbol) ||
           bySymbol(STATE.data.profileAll, symbol) ||
           {};
  }

  function getEPS(symbol) {
    return bySymbol(STATE.data.epsHistory, symbol) || {};
  }

  function getM2Exposure(symbol) {
    const direct = bySymbol(STATE.data.m2Exposure, symbol) || {};
    const sym = normalizeSymbol(symbol);

    const fcnRows = asArray(STATE.data.fcnPool).filter(x => {
      const status = String(x.status || "").toLowerCase();
      const isActive = status !== "closed" && status !== "exit" && status !== "matured" && x.has_position !== false;
      const basket = Array.isArray(x.basket) ? x.basket.map(normalizeSymbol) : [];
      const directSym = normalizeSymbol(x.symbol || x.ticker || x.underlying);
      return isActive && (directSym === sym || basket.includes(sym));
    });

    const amount = sum(fcnRows.map(x => firstNum(
      x.fcn_amount_usd,
      x.amount_usd,
      x.notional_usd,
      x.principal_usd,
      x.amt,
      x.amount,
      0
    )));

    const activeCount = fcnRows.length;
    const brokers = {};
    fcnRows.forEach(x => {
      const b = x.tw_bank || x.broker || x.bank || x.account || "Unknown";
      brokers[b] = (brokers[b] || 0) + firstNum(
        x.fcn_amount_usd,
        x.amount_usd,
        x.notional_usd,
        x.principal_usd,
        x.amt,
        x.amount,
        0
      );
    });

    return {
      ...direct,
      fcn_amount_usd: amount,
      active_fcn_count: activeCount,
      concentration_pct: firstNum(direct.concentration_pct, direct.exposure_pct, direct.weight_pct),
      broker_breakdown: direct.broker_breakdown || brokers,
      active_fcn_rows: fcnRows
    };
  }

  // M6 stock inventory is intentionally not deducted at this stage.
  // Current allocation source of truth = fcn_pool active basket exposure.

  function firstNum(...vals) {
    for (const v of vals) {
      const n = safeNum(v);
      if (n !== null) return n;
    }
    return null;
  }

  function firstVal(...vals) {
    for (const v of vals) {
      if (v !== null && v !== undefined && v !== "") return v;
    }
    return null;
  }

  function sum(arr) {
    return arr.reduce((a, b) => a + (safeNum(b, 0) || 0), 0);
  }

  /* -----------------------------
     CC source / confidence
     A/B/C/D = data credibility, not EPS count
  ----------------------------- */

  function buildCCSource(symbol, m1, m7, runtime, eps) {
    // Priority: official m1_scores.json quality fields.
    // CC is data credibility, not just data existence.
    const officialGrade = String(
      m1.eps_coverage_grade ||
      m1.cc_rank ||
      m1.cc_grade ||
      ""
    ).toUpperCase();

    const officialLayer = String(
      m1.eps_layer ||
      m1.eps_rank_label ||
      m1.eps_cc_source ||
      ""
    );

    const officialFlags = Array.isArray(m1.eps_quality_flags) ? m1.eps_quality_flags : [];
    const officialMissing = Array.isArray(m1.missing_fields) ? m1.missing_fields : [];

    const runtimeOk = hasRuntimeData(runtime);
    const globalOk = hasGlobalOrFundamental(runtime, m7, m1);

    if (["A", "B", "C", "D"].includes(officialGrade)) {
      const epsOk = officialGrade === "A" || officialGrade === "B";
      const epsLabel = officialLayer || (
        officialGrade === "A" ? "Full EPS" :
        officialGrade === "B" ? "Partial EPS" :
        officialGrade === "C" ? "Fallback / Runtime Fundamental" :
        "Missing / Proxy"
      );

      const missing = [];
      if (officialGrade === "C") missing.push("EPS fallback / partial");
      if (officialGrade === "D") missing.push("EPS missing / proxy");
      if (!runtimeOk) missing.push("runtime");
      if (!globalOk) missing.push("global/fundamental");
      officialMissing.forEach(x => {
        if (x && !missing.includes(x)) missing.push(x);
      });

      const scoreMap = { A: 1.0, B: 0.8, C: 0.6, D: 0.3 };

      return {
        grade: officialGrade,
        score: scoreMap[officialGrade],
        epsOk,
        runtimeOk,
        globalOk,
        missing,
        text: `CC-${officialGrade}`,
        note: `${epsLabel}${officialFlags.length ? "｜" + officialFlags.join(" / ") : ""}`,
        eps_status: epsLabel,
        eps_layer: officialLayer,
        eps_quality_flags: officialFlags
      };
    }

    // Fallback for older data: use a conservative existence-based check.
    const epsStatus = classifyEPSFallback(eps);
    const epsOk = epsStatus.grade === "A" || epsStatus.grade === "B";

    let score = 0;
    if (epsStatus.grade === "A") score += 0.34;
    else if (epsStatus.grade === "B") score += 0.27;
    else if (epsStatus.grade === "C") score += 0.18;
    else score += 0.05;

    if (runtimeOk) score += 0.33;
    if (globalOk) score += 0.33;

    let grade = "D";
    if (score >= 0.90) grade = "A";
    else if (score >= 0.70) grade = "B";
    else if (score >= 0.50) grade = "C";

    const missing = [];
    if (!epsOk) missing.push(epsStatus.label);
    if (!runtimeOk) missing.push("runtime");
    if (!globalOk) missing.push("global/fundamental");

    return {
      grade,
      score,
      epsOk,
      runtimeOk,
      globalOk,
      missing,
      text: `CC-${grade}`,
      note: missing.length ? `待補：${missing.join(" / ")}` : "EPS + runtime + global 資料完整",
      eps_status: epsStatus.label,
      eps_layer: epsStatus.layer,
      eps_quality_flags: epsStatus.flags
    };
  }

  function classifyEPSFallback(eps) {
    if (!eps || !Object.keys(eps).length) {
      return { grade: "D", label: "EPS Missing / Proxy", layer: "missing", flags: ["missing_eps"] };
    }

    const hist = eps.history || eps.historical_eps || eps.annual_eps || eps.eps_history || [];
    const fwd = eps.forward || eps.forward_eps || eps.estimates || eps.eps_forward || [];
    const h = Array.isArray(hist) ? hist.length : 0;
    const f = Array.isArray(fwd) ? fwd.length : 0;

    const status = String(eps.eps_status || eps.cc_source || eps.source || "").toLowerCase();
    const flags = [];

    if (status.includes("fallback") || status.includes("proxy") || status.includes("global")) flags.push("fallback_or_proxy");
    if (h < 3) flags.push("eps_history_lt_3");
    if (f < 2) flags.push("eps_forward_lt_2");

    if (status.includes("runtime_fundamental_fallback")) {
      return { grade: "C", label: "Runtime Fundamental Fallback", layer: "fallback", flags };
    }
    if (status.includes("proxy") || status.includes("global")) {
      return { grade: "D", label: "EPS Proxy / Global", layer: "proxy", flags };
    }
    if (h >= 3 && f >= 2) {
      return { grade: "A", label: "Full EPS", layer: "full", flags };
    }
    if (h >= 1 || f >= 1 || eps.eps_basis || eps.future_profit || eps.future_growth) {
      return { grade: "B", label: "Partial EPS", layer: "partial", flags };
    }
    return { grade: "D", label: "EPS Missing / Proxy", layer: "missing", flags };
  }

  function hasEPSData(eps) {
    const c = classifyEPSFallback(eps);
    return c.grade === "A" || c.grade === "B";
  }

  function hasRuntimeData(runtime) {
    return firstNum(
      runtime.price,
      runtime.last_price,
      runtime.close,
      runtime.current_price,
      runtime.price_now
    ) !== null;
  }

  function hasGlobalOrFundamental(runtime, m7, m1) {
    return firstNum(
      runtime.forward_pe,
      runtime.trailing_pe,
      runtime.ttm_eps,
      runtime.eps_ttm,
      runtime.market_cap,
      m7.valuation_score,
      m7.m7_v2_score,
      m1.m1_score
    ) !== null;
  }

  /* -----------------------------
     M6 Forecast Adapter / MM One-line Decision
     M6 is a display input here. MM does not run model logic.
  ----------------------------- */

  function getM6Final(m6, horizon) {
    return m6 && m6.forecast && m6.forecast[horizon] && m6.forecast[horizon].final
      ? m6.forecast[horizon].final
      : {};
  }

  function getM6BeforeDecision(m6, horizon) {
    return m6 && m6.forecast && m6.forecast[horizon] && m6.forecast[horizon].price_weighted_before_decision
      ? m6.forecast[horizon].price_weighted_before_decision
      : {};
  }

  function getM6DecisionAdjustment(m6, horizon) {
    return m6 && m6.forecast && m6.forecast[horizon] && m6.forecast[horizon].decision_adjustment
      ? m6.forecast[horizon].decision_adjustment
      : {};
  }

  function getM6OneMonthUpside(m6) {
    return firstNum(
      m6 && m6.weighted_upside_pct_1m,
      m6 && m6.forecast && m6.forecast["1m"] && m6.forecast["1m"].final
        ? m6.forecast["1m"].final.weighted_upside_pct_final
        : null,
      m6 && m6.flat && m6.flat.final_weighted_1m && m6.today_price
        ? ((m6.flat.final_weighted_1m / m6.today_price) - 1) * 100
        : null
    );
  }

  function classifyFcnTiming(d) {
    const m6 = d.m6;
    const up1m = getM6OneMonthUpside(m6);
    const mode = m6 ? (m6.decision_mode || (m6.flat && m6.flat.decision_mode) || "") : "";
    const dir = m6 ? (m6.short_direction || (m6.flat && m6.flat.short_direction) || "") : "";

    if (!m6) {
      return {
        key: "missing",
        label: "M6資料不足",
        allocation: "0%",
        tone: "warn",
        action: "先列候選，等待價格預測後再決定投入比例。"
      };
    }

    if (dir === "down" || (up1m !== null && up1m < -2)) {
      return {
        key: "pullback",
        label: "短線回檔 / 甜甜價",
        allocation: "70%~100%",
        tone: "ok",
        action: "可分批布局FCN，投入比例可提高，但仍需確認strike與票息。"
      };
    }

    if (mode === "A" || (up1m !== null && Math.abs(up1m) < 1)) {
      return {
        key: "flat",
        label: "短線盤整",
        allocation: "50%~70%",
        tone: "warn",
        action: "可做中等配置FCN，以收息為主，不急著加滿。"
      };
    }

    if (dir === "up" && up1m !== null && up1m > 5) {
      return {
        key: "strong_up",
        label: "短線急速上行",
        allocation: "0%~20%",
        tone: "bad",
        action: "不追價，降低配置或僅做保守低strike FCN。"
      };
    }

    if (dir === "up" && up1m !== null && up1m > 1) {
      return {
        key: "mild_up",
        label: "短線溫和上行",
        allocation: "30%~50%",
        tone: "warn",
        action: "可小幅配置FCN，避免追高，strike需保守。"
      };
    }

    if (dir === "up") {
      return {
        key: "up",
        label: "短線偏上",
        allocation: "30%~50%",
        tone: "warn",
        action: "可保守配置FCN，但不建議追價。"
      };
    }

    return {
      key: "neutral",
      label: "短線中性",
      allocation: "40%~60%",
      tone: "warn",
      action: "可候選觀察，等待更明確價格區間。"
    };
  }

  function buildM1Text(d) {
    const m1 = d.m1Score;
    if (m1 === null) return "M1體質資料不足";
    if (m1 >= 8) return "M1體質佳";
    if (m1 >= 7) return "M1體質可";
    return "M1體質偏弱";
  }

  function buildM7Text(d) {
    const valuationGap = d.valuationGapPct;
    if (valuationGap === null) return "M7估值資料不足";
    if (valuationGap >= 20) return "M7估值偏高";
    if (valuationGap >= 10) return "M7估值略高";
    if (valuationGap <= -10) return "M7估值有折價";
    return "M7估值合理";
  }

  function buildM2Text(d) {
    const exposurePct = firstNum(d.m2.concentration_pct, d.m2.exposure_pct, d.m2.weight_pct);
    const activeCount = firstNum(d.m2.active_fcn_count);
    if (exposurePct !== null && exposurePct >= 20) return "M2曝險過高";
    if (exposurePct !== null && exposurePct >= 10) return "M2曝險偏高";
    if (activeCount !== null && activeCount >= 3) return "M2同底層檔數偏多";
    return "M2曝險合理";
  }


  const FCN_CAP_RULES = {
    core: 500000,
    growth: 300000,
    defensive: 300000,
    defense: 300000,
    income: 200000,
    incoming: 200000,
    speculative: 30000
  };

  const FCN_CAP_EXCEPTIONS = {
    NVDA: 700000,
    TSM: 1000000,
    SMH: 700000,
    GOOG: 700000
  };

  function getFcnBaseCap(d) {
    const sym = normalizeSymbol(d.symbol);
    if (FCN_CAP_EXCEPTIONS[sym]) {
      return { amount: FCN_CAP_EXCEPTIONS[sym], reason: "例外上限" };
    }

    const category = String(firstVal(d.m1.category, d.m7.category, d.runtime.category, "") || "").toLowerCase();
    const amount = FCN_CAP_RULES[category] || FCN_CAP_RULES.core;
    return { amount, reason: category || "core/default" };
  }

  function fmtUsd(v, digits = 0) {
    const n = safeNum(v);
    if (n === null) return "--";
    return `USD ${n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  const FCN_TOTAL_BUDGET_USD = 1200000;
  const DAILY_ORDER_BUCKETS = [0, 10000, 20000, 30000, 50000];

  function isActiveFcn(row) {
    const status = String(row && row.status || "").toLowerCase();
    return status === "active" && row && row.has_position !== false;
  }

  function getActiveFcnRows() {
    return asArray(STATE.data.fcnPool).filter(isActiveFcn);
  }

  function daysToDate(dateStr) {
    if (!dateStr) return null;
    const t = new Date(dateStr).getTime();
    if (!Number.isFinite(t)) return null;
    return Math.ceil((t - Date.now()) / 86400000);
  }

  function getFHAmt(row) {
    return firstNum(row && row.fcn_amount_usd, row && row.amount_usd, row && row.notional_usd, row && row.principal_usd, row && row.amt, row && row.amount, 0) || 0;
  }

  function buildPortfolioAllocationContext() {
    const rows = getActiveFcnRows();
    const activeAmt = sum(rows.map(getFHAmt));
    const maturityRows = rows.filter(x => {
      const days = daysToDate(x.maturity_time || x.exit_time);
      return days !== null && days >= 0 && days <= 10;
    });
    const maturityAmt = sum(maturityRows.map(getFHAmt));
    const availableCash = Math.max(0, FCN_TOTAL_BUDGET_USD - activeAmt - maturityAmt);
    return {
      total_budget_usd: FCN_TOTAL_BUDGET_USD,
      active_fcn_amt_usd: activeAmt,
      maturity_reserved_usd: maturityAmt,
      available_cash_usd: availableCash,
      active_count: rows.length,
      maturity_count: maturityRows.length
    };
  }

  function bucketFloor(amount) {
    const n = safeNum(amount, 0) || 0;
    let out = 0;
    DAILY_ORDER_BUCKETS.forEach(b => { if (n >= b) out = b; });
    return out;
  }

  function clampDailyBucket(index, available, portfolioCash) {
    const maxByAvailable = bucketFloor(Math.min(available, portfolioCash, 50000));
    if (maxByAvailable <= 0) return 0;
    const maxIndex = DAILY_ORDER_BUCKETS.indexOf(maxByAvailable);
    const idx = Math.max(0, Math.min(index, maxIndex));
    return DAILY_ORDER_BUCKETS[idx];
  }

  function buildDailySuggestion(d, planBase) {
    const timing = classifyFcnTiming(d);
    const portfolio = planBase.portfolio_context;
    const cap = planBase.cap_amount || 0;
    const invested = planBase.m2_invested || 0;
    const investedRatio = cap > 0 ? invested / cap : 1;

    if (planBase.available <= 0 || portfolio.available_cash_usd <= 0 || planBase.over_limit) {
      return { amount: 0, amount_text: fmtUsd(0, 0), bucket_label: "不下單", probability_hint: "風險 / 額度限制", reasons: ["可再加碼金額為 0 或資金水位不足"] };
    }

    // Default = USD 20k. This is the normal case and should happen most often (~70%).
    let idx = 2;
    const reasons = ["常態標準單：USD 20,000（約70%情境）"];

    if (timing.key === "pullback") { idx += 1; reasons.push("M6短線回檔 / 甜甜價：上調一檔"); }
    else if (timing.key === "strong_up") { idx -= 2; reasons.push("M6短線急速上行：下調兩檔"); }
    else if (["mild_up", "up", "missing"].includes(timing.key)) { idx -= 1; reasons.push("M6不是甜甜價：下調一檔"); }

    if (investedRatio >= 1) { idx = 0; reasons.push("已達或超過單股上限：今日不新增"); }
    else if (investedRatio >= 0.70) { idx -= 1; reasons.push("已投資比例超過70%：下調一檔"); }
    else if (investedRatio <= 0.30) { idx += 1; reasons.push("已投資比例低於30%：可上調一檔"); }

    if (portfolio.available_cash_usd < 50000) { idx = Math.min(idx, 1); reasons.push("可運用FCN資金低於5萬：最多試單"); }
    else if (portfolio.available_cash_usd < 100000) { idx -= 1; reasons.push("可運用FCN資金低於10萬：下調一檔"); }

    const amount = clampDailyBucket(idx, planBase.available, portfolio.available_cash_usd);
    const label = amount === 0 ? "不下單" : amount === 10000 ? "試單" : amount === 20000 ? "標準單 / 70%" : amount === 30000 ? "偏積極" : "最大單";
    return {
      amount,
      amount_text: fmtUsd(amount, 0),
      bucket_label: label,
      probability_hint: "USD 0~50,000；常態 USD 20,000，最高 USD 50,000",
      reasons
    };
  }

  function buildFcnAllocationPlan(d) {
    const cap = getFcnBaseCap(d);
    const timing = classifyFcnTiming(d);
    const m2Invested = firstNum(d.m2.fcn_amount_usd, 0) || 0;
    const availableRaw = cap.amount - m2Invested;
    const available = Math.max(0, availableRaw);
    const overLimit = availableRaw < 0;
    const portfolio = buildPortfolioAllocationContext();

    const base = {
      cap_amount: cap.amount,
      cap_reason: cap.reason,
      timing_strength: timing.allocation,
      timing_label: timing.label,
      timing_tone: timing.tone,
      m2_invested: m2Invested,
      available_raw: availableRaw,
      available,
      over_limit: overLimit,
      portfolio_context: portfolio,
      available_text: fmtUsd(available, 0),
      cap_text: fmtUsd(cap.amount, 0),
      invested_text: fmtUsd(m2Invested, 0),
      portfolio_cash_text: fmtUsd(portfolio.available_cash_usd, 0)
    };

    const daily = buildDailySuggestion(d, base);
    return { ...base, daily_suggested: daily, daily_text: daily.amount_text };
  }

  function buildFcnAction(d) {
    const m1 = d.m1Score;
    const valuationGap = d.valuationGapPct;
    const trendScore = d.trendScore;
    const exposurePct = firstNum(d.m2.concentration_pct, d.m2.exposure_pct, d.m2.weight_pct);
    const plan = buildFcnAllocationPlan(d);

    if (m1 !== null && m1 < 6.5) return "不適合作為新FCN底層。";
    if (trendScore !== null && trendScore < 5.5) return "FCN暫停新增，避免接到下行趨勢。";
    if (plan.over_limit) return `已超過單股可投資上限，暫停加碼；目前超出 ${fmtUsd(Math.abs(plan.available_raw), 0)}。`;
    if (plan.available <= 0) return "可再加碼額度為 0，先不新增同底層FCN。";
    if (exposurePct !== null && exposurePct >= 20) return "暫停新增FCN，先控管同底層集中度。";
    if (valuationGap !== null && valuationGap >= 20) return `估值偏高，不追價；若要做FCN，僅在 ${plan.available_text} 內低比例與低strike。`;
    if (exposurePct !== null && exposurePct >= 10) return `曝險偏高，不加碼同底層；僅在 ${plan.available_text} 內保守低比例FCN。`;
    if (valuationGap !== null && valuationGap >= 10) return `估值略高，可再加碼額度 ${plan.available_text}，但strike仍需保守。`;
    return `可再加碼額度 ${plan.available_text}；投資強度參考 ${plan.timing_strength}，仍需確認strike與票息。`;
  }

  function buildDecisionCoreLine(d) {
    const m1Text = buildM1Text(d);
    const m7Text = buildM7Text(d);
    const m2Text = buildM2Text(d);
    const timing = classifyFcnTiming(d);

    if (d.m1Score !== null && d.m1Score < 6.5) {
      return `${d.symbol}｜${m1Text}，${m7Text}，${m2Text}。`;
    }

    if (d.trendScore !== null && d.trendScore < 5.5) {
      return `${d.symbol}｜${m1Text}，${m7Text}，M7長趨勢偏弱，${m2Text}。`;
    }

    return `${d.symbol}｜${m1Text}，${m7Text}，M6${timing.label}，${m2Text}。`;
  }

  function buildOneLineDecision(d) {
    return `${buildDecisionCoreLine(d).replace(/[。.]$/, "")}；${buildFcnAction(d)}`;
  }

  /* -----------------------------
     Decision Engine
  ----------------------------- */

  function buildDecision(symbol) {
    const runtime = getRuntime(symbol);
    const m7 = getM7(symbol);
    const m1 = getM1(symbol);
    const profile = getProfile(symbol);
    const eps = getEPS(symbol);
    const m2 = getM2Exposure(symbol);
    const m6 = getM6(symbol);
    const cc = buildCCSource(symbol, m1, m7, runtime, eps);

    const price = firstNum(runtime.price, runtime.last_price, runtime.close, runtime.current_price, runtime.price_now);
    const fairPrice = firstNum(
      m7.regression_fair_price_now,
      m7.fair_price,
      m7.fair_value,
      runtime.regression_fair_price_now,
      runtime.fair_price
    );

    const valuationGapPct = price && fairPrice ? ((price - fairPrice) / fairPrice) * 100 : null;

    const m1Score = firstNum(m1.m1_score);
    const m7Score = firstNum(m7.m7_v2_score, m7.m7_score, m7.score);
    const valuationScore = firstNum(m7.valuation_score, m7.valuation);
    const trendScore = firstNum(m7.trend_score, m7.trend);
    const structureScore = firstNum(m7.structure_score, m7.structure);
    const moneyScore = firstNum(m7.money_score, m7.money);
    const timingScore = firstNum(m7.timing_score, m7.timing);

    const r2 = firstNum(
      m7.best_structure_r2,
      m7.structure_r2,
      m7.regression_r2,
      runtime.best_structure_r2
    );

    const exposurePct = firstNum(m2.concentration_pct, m2.exposure_pct, m2.weight_pct);
    const exposureLevel = getExposureLevel(exposurePct, m2.active_fcn_count);

    const qualityLevel = getScoreLevel(m1Score, 8, 7);
    const valuationLevel = getValuationLevel(valuationGapPct, valuationScore);
    const trendLevel = getTrendLevel(trendScore, r2);
    const ccLevel = cc.grade;

    const factors = [
      {
        key: "M1 Quality",
        zh: "股票品質",
        value: m1Score === null ? "--" : fmtNum(m1Score, 2),
        detail: qualityLevel.detail,
        status: qualityLevel.status,
        bar: scoreToBar(m1Score),
        source: "M1"
      },
      {
        key: "Valuation",
        zh: "估值位置",
        value: valuationGapPct === null ? (valuationScore === null ? "--" : fmtNum(valuationScore, 2)) : fmtPct(valuationGapPct),
        detail: valuationLevel.detail,
        status: valuationLevel.status,
        bar: valuationToBar(valuationGapPct, valuationScore),
        source: "M7"
      },
      {
        key: "Trend",
        zh: "趨勢品質",
        value: trendScore === null ? "--" : fmtNum(trendScore, 2),
        detail: trendLevel.detail,
        status: trendLevel.status,
        bar: scoreToBar(trendScore),
        source: "M7"
      },
      {
        key: "M2 Exposure",
        zh: "曝險壓力",
        value: exposurePct === null ? (m2.active_fcn_count ? `${m2.active_fcn_count} FCN` : "--") : fmtPct(exposurePct),
        detail: exposureLevel.detail,
        status: exposureLevel.status,
        bar: exposureToBar(exposurePct, m2.active_fcn_count),
        source: "M2"
      },
      {
        key: "CC Source",
        zh: "資料可信度",
        value: cc.text,
        detail: cc.note,
        status: cc.grade === "A" || cc.grade === "B" ? "ok" : cc.grade === "C" ? "warn" : "bad",
        bar: Math.round(cc.score * 100),
        source: "CC"
      }
    ];

    const final = finalDecision({
      m1Score,
      m7Score,
      valuationGapPct,
      valuationScore,
      trendScore,
      exposurePct,
      activeFcnCount: m2.active_fcn_count,
      cc
    });

    return {
      symbol: normalizeSymbol(symbol),
      runtime,
      m7,
      m1,
      profile,
      eps,
      m2,
      m6,
      cc,
      price,
      fairPrice,
      valuationGapPct,
      m1Score,
      m7Score,
      valuationScore,
      trendScore,
      structureScore,
      moneyScore,
      timingScore,
      r2,
      factors,
      final
    };
  }

  function finalDecision(x) {
    const ccWeak = x.cc.grade === "D";
    const highQuality = x.m1Score !== null && x.m1Score >= 8;
    const okQuality = x.m1Score !== null && x.m1Score >= 7;
    const lowQuality = x.m1Score !== null && x.m1Score < 6.5;
    const overValued = x.valuationGapPct !== null && x.valuationGapPct >= 15;
    const fairOrCheap = x.valuationGapPct !== null && x.valuationGapPct <= 5;
    const veryCheap = x.valuationGapPct !== null && x.valuationGapPct <= -10;
    const badValScore = x.valuationScore !== null && x.valuationScore < 5.5;
    const strongTrend = x.trendScore !== null && x.trendScore >= 7.5;
    const weakTrend = x.trendScore !== null && x.trendScore < 5.5;
    const highExposure = (x.exposurePct !== null && x.exposurePct >= 15) || (x.activeFcnCount !== null && x.activeFcnCount >= 3);

    if (ccWeak) {
      return {
        code: "DATA_WAIT",
        label: "DATA WAIT",
        zh: "先補資料",
        status: "warn",
        reason: "CC-D：EPS / runtime / global 至少兩層不足，MM 不應直接給進場結論。",
        fcn: "不建議新做 FCN；先補資料再評估。"
      };
    }

    if (lowQuality) {
      return {
        code: "REJECT",
        label: "REJECT",
        zh: "不進主池",
        status: "bad",
        reason: "M1 quality 低於主池門檻，除非有特殊事件，不應進 Pool30。",
        fcn: "不適合當 FCN 底層。"
      };
    }

    if (highQuality && overValued && highExposure) {
      return {
        code: "WAIT_EXPOSURE",
        label: "WAIT",
        zh: "品質好但估值與曝險偏高",
        status: "warn",
        reason: "M1 品質夠，但估值高於 fair anchor 且 M2 曝險偏高，追高會放大 FCN 接股風險。",
        fcn: "只適合觀察或等折價；不建議加碼同底層 FCN。"
      };
    }

    if (highQuality && overValued) {
      return {
        code: "WAIT_VALUATION",
        label: "WAIT",
        zh: "品質好但估值偏貴",
        status: "warn",
        reason: "M1 quality 通過，但現價高於 regression / anchor 合理區，適合等回落。",
        fcn: "FCN 可列候選，但 coupon 要補償估值風險。"
      };
    }

    if (okQuality && fairOrCheap && strongTrend && !highExposure) {
      return {
        code: "BUY_OR_FCN_OK",
        label: "FCN OK",
        zh: "可研究進場 / FCN",
        status: "ok",
        reason: "M1 quality 達標，估值未明顯高估，趨勢仍在，且曝險沒有過熱。",
        fcn: "可進 FCN 候選；仍需看條件、下檔距離與票息。"
      };
    }

    if (okQuality && veryCheap && !weakTrend) {
      return {
        code: "VALUE_WATCH",
        label: "WATCH",
        zh: "估值有吸引力，等確認",
        status: "ok",
        reason: "估值相對 fair anchor 有折價，但仍需確認趨勢與基本面沒有惡化。",
        fcn: "可放入觀察名單；適合等條件變好。"
      };
    }

    if (badValScore && !strongTrend) {
      return {
        code: "WAIT_WEAK_SETUP",
        label: "WAIT",
        zh: "分數未形成一致訊號",
        status: "warn",
        reason: "估值或趨勢沒有同時支持進場，暫時不應由 MM 推動動作。",
        fcn: "不急著做；等 M7 valuation / trend 至少一項改善。"
      };
    }

    return {
      code: "WATCH",
      label: "WATCH",
      zh: "觀察",
      status: "warn",
      reason: "M1 / M7 / M2 沒有形成明確 BUY 或 REJECT，維持觀察。",
      fcn: "可放候選，但不自動進入新 FCN。"
    };
  }

  function getScoreLevel(score, strong, pass) {
    if (score === null) return { status: "warn", detail: "M1 score missing" };
    if (score >= strong) return { status: "ok", detail: `≥ ${strong}，品質層級可進主池候選` };
    if (score >= pass) return { status: "warn", detail: `≥ ${pass}，可觀察但需要 M7 / CC 支持` };
    return { status: "bad", detail: `< ${pass}，不適合主池` };
  }

  function getValuationLevel(gapPct, valuationScore) {
    if (gapPct !== null) {
      if (gapPct >= 20) return { status: "bad", detail: `高於 fair price 約 ${fmtPct(gapPct)}，追高風險高` };
      if (gapPct >= 10) return { status: "warn", detail: `高於 fair price 約 ${fmtPct(gapPct)}，等待較合理` };
      if (gapPct <= -10) return { status: "ok", detail: `低於 fair price 約 ${fmtPct(Math.abs(gapPct))}，估值有吸引力` };
      return { status: "ok", detail: "接近 fair price，估值未明顯失控" };
    }
    if (valuationScore === null) return { status: "warn", detail: "valuation data missing" };
    if (valuationScore >= 7) return { status: "ok", detail: "valuation score 偏佳" };
    if (valuationScore >= 5.5) return { status: "warn", detail: "valuation score 中性" };
    return { status: "bad", detail: "valuation score 偏弱" };
  }

  function getTrendLevel(trendScore, r2) {
    if (trendScore === null) return { status: "warn", detail: "trend score missing" };
    const r2Text = r2 === null ? "" : `，R²=${fmtNum(r2, 2)}`;
    if (trendScore >= 8) return { status: "ok", detail: `趨勢分數高${r2Text}` };
    if (trendScore >= 6.5) return { status: "ok", detail: `趨勢仍可支持持有 / 觀察${r2Text}` };
    if (trendScore >= 5) return { status: "warn", detail: `趨勢中性${r2Text}` };
    return { status: "bad", detail: `趨勢偏弱${r2Text}` };
  }

  function getExposureLevel(exposurePct, activeFcnCount) {
    if (exposurePct !== null) {
      if (exposurePct >= 20) return { status: "bad", detail: "M2 concentration 偏高，避免同底層加碼" };
      if (exposurePct >= 10) return { status: "warn", detail: "已有一定曝險，新 FCN 需保守" };
      return { status: "ok", detail: "曝險可控" };
    }
    if (activeFcnCount >= 3) return { status: "warn", detail: `${activeFcnCount} 檔 FCN，需檢查集中度` };
    if (activeFcnCount > 0) return { status: "ok", detail: `${activeFcnCount} 檔 FCN，曝險資料部分可用` };
    return { status: "ok", detail: "目前未偵測到 FCN 曝險" };
  }

  function scoreToBar(score) {
    if (score === null) return 0;
    return Math.round(clamp(score, 0, 10) * 10);
  }

  function valuationToBar(gapPct, score) {
    if (gapPct !== null) {
      const normalized = 100 - clamp((gapPct + 30) / 60 * 100, 0, 100);
      return Math.round(normalized);
    }
    return scoreToBar(score);
  }

  function exposureToBar(exposurePct, count) {
    if (exposurePct !== null) return Math.round(clamp(exposurePct, 0, 30) / 30 * 100);
    return Math.round(clamp(count || 0, 0, 5) / 5 * 100);
  }


  /* -----------------------------
     Profile / narrative adapter
     Purpose:
     - m1_new_stock.html can read multiple profile schemas.
     - MM C1 should not only read one_line / business_summary.
     - This adapter maps deep card + generic card + old template schemas into one MM narrative.
  ----------------------------- */

  function cleanText(v) {
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.map(cleanText).filter(Boolean).join(" ");
    if (typeof v === "object") {
      return Object.values(v).map(cleanText).filter(Boolean).join(" ");
    }
    return String(v).replace(/\s+/g, " ").trim();
  }

  function pickText(...vals) {
    for (const v of vals) {
      const t = cleanText(v);
      if (t) return t;
    }
    return "";
  }

  function sentenceLimit(text, maxSentences = 3, maxChars = 260) {
    const t = cleanText(text);
    if (!t) return "";
    const parts = t
      .split(/(?<=[。.!?？])\s+/)
      .map(x => x.trim())
      .filter(Boolean);

    let out = parts.length ? parts.slice(0, maxSentences).join(" ") : t;
    if (out.length > maxChars) out = out.slice(0, maxChars).replace(/[，,、;；:\s]+$/g, "") + "…";
    return out;
  }

  function getModuleText(profile, keys = []) {
    if (!profile || typeof profile !== "object") return "";

    const modules = profile.modules || profile.sections || profile.research || profile.template || {};
    for (const k of keys) {
      const direct = profile[k];
      const nested = modules[k];
      const t = pickText(
        direct && direct.summary,
        direct && direct.text,
        direct && direct.content,
        direct && direct.points,
        direct,
        nested && nested.summary,
        nested && nested.text,
        nested && nested.content,
        nested && nested.points,
        nested
      );
      if (t) return t;
    }

    return "";
  }

  function buildProfileNarrative(profile, symbol) {
    const hasProfile = !!(profile && Object.keys(profile).length);

    const companyName = pickText(
      profile && profile.name,
      profile && profile.company_name,
      profile && profile.title
    );

    const positioning = pickText(
      profile && profile.one_line,
      profile && profile.company_positioning,
      profile && profile.business_summary,
      profile && profile.summary,
      profile && profile.description,
      profile && profile.company_overview,
      profile && profile.overview,
      profile && profile.template && profile.template.business_summary,
      profile && profile.template && profile.template.why_in_m1,
      getModuleText(profile, ["company_structure", "business_model", "company_overview", "business_summary"])
    );

    const customer = pickText(
      profile && profile.customer_analysis,
      profile && profile.customers,
      profile && profile.customer,
      getModuleText(profile, ["customer_analysis", "competition", "market_view"])
    );

    const decision = pickText(
      profile && profile.final_decision,
      profile && profile.investment_view,
      profile && profile.fcn_view,
      profile && profile.valuation_and_timing,
      profile && profile.template && profile.template.final_decision,
      profile && profile.template && profile.template.fcn_view,
      getModuleText(profile, ["final_decision", "risk_opportunity", "valuation_and_timing", "fcn_view"])
    );

    const merged = sentenceLimit(
      [positioning, customer, decision].filter(Boolean).join(" "),
      4,
      360
    );

    return {
      hasProfile,
      companyName,
      oneLine: merged || `${symbol}：Profile Missing，目前僅顯示 M1 / M7 / M2 / CC 數據；建議補 data/m1/m1_stock_profile_all.json 或 m1_stock_profile.json。`,
      sourceLabel: hasProfile
        ? (profile.source || profile.profile_source || profile.type || profile.research_level || "profile")
        : "missing"
    };
  }


  /* -----------------------------
     Rendering
  ----------------------------- */

  function render(symbol = STATE.activeSymbol) {
    const root = $("c1-stock-cockpit");
    if (!root) return;

    STATE.activeSymbol = normalizeSymbol(symbol || DEFAULT_SYMBOL);
    const input = $("mm-c1-search-fallback");
    if (input && normalizeSymbol(input.value) !== STATE.activeSymbol) input.value = STATE.activeSymbol;
    const d = buildDecision(STATE.activeSymbol);

    root.innerHTML = `
      ${styleBlock()}
      <div class="stock-header mm-c1-enhanced">
        ${renderL0(d)}
        ${renderL1(d)}
      </div>
      <div class="c1-details mm-c1-layers">
        ${renderL2(d)}
        ${renderL3(d)}
        ${renderL4(d)}
      </div>
    `;

    syncActionLinks(STATE.activeSymbol);
  }

  function renderL0(d) {
    const narrative = buildProfileNarrative(d.profile, d.symbol);

    const name = firstVal(
      narrative.companyName,
      d.m1.name,
      d.m7.name,
      d.runtime.name,
      d.symbol
    );

    const cat = firstVal(d.m1.category, d.m7.category, d.runtime.category, "--");
    const sub = firstVal(d.m1.category_sub, d.m7.category_sub, d.runtime.category_sub, d.m7.subsector, "--");

    const oneLine = narrative.oneLine;

    const rawRet1d = firstNum(d.runtime.ret_1d, d.runtime.change_pct, d.runtime.day_change_pct);
    const rawRet1w = firstNum(d.runtime.ret_1w, d.runtime.return_1w);
    const rawRet1m = firstNum(d.runtime.ret_1m, d.runtime.return_1m);
    const rawRet3m = firstNum(d.runtime.ret_3m, d.runtime.return_3m, d.runtime.proxy_return_3m);
    const rawRet12m = firstNum(d.runtime.ret_12m, d.runtime.ret_1y, d.runtime.return_12m);

    const ret1d = normalizeReturnPct(rawRet1d, d.runtime, "1d");
    const ret1w = normalizeReturnPct(rawRet1w, d.runtime, "1w");
    const ret1m = normalizeReturnPct(rawRet1m, d.runtime, "1m");
    const ret3m = normalizeReturnPct(rawRet3m, d.runtime, "3m");
    const ret12m = normalizeReturnPct(rawRet12m, d.runtime, "12m");

    const volumeRatio = firstNum(d.runtime.volume_ratio, d.m7.volume_ratio);
    const pos12m = firstNum(d.runtime.position_12m_pct, d.runtime.price_position_12m, d.runtime.range_position_12m);
    const rangePos = clamp(pos12m !== null ? (Math.abs(pos12m) <= 1 ? pos12m * 100 : pos12m) : 50, 0, 100);

    return `
      <div class="stock-header-grid">
        <div>
          <div class="stock-title-row">
            <div class="logo-pill">
              <div class="sym">${esc(d.symbol)}</div>
              <div class="cat">${esc(String(cat).toUpperCase())}</div>
            </div>
            <div class="stock-title">
              <h2>${esc(name)}</h2>
              <div class="one-line">${esc(oneLine)}</div>
              <div class="meta-row">
                <span class="chip">Category：${esc(cat)}</span>
                <span class="chip">Sub-category：${esc(sub)}</span>
                <span class="chip ${narrative.hasProfile ? "ok" : "warn"}">Profile：${esc(narrative.sourceLabel)}</span>
                <span class="chip ${ccClass(d.cc.grade)}">${esc(d.cc.text)}：${esc(d.cc.note)}</span>
              </div>
            </div>
          </div>

          <div class="price-strip">
            <div class="mini-kpi"><div class="k">Today Price</div><div class="v">${fmtNum(d.price, 2)}</div><div class="d">現價 / runtime</div></div>
            <div class="mini-kpi"><div class="k">Δ%</div><div class="v ${retClass(ret1d)}">${fmtPctPoint(ret1d, 1)}</div><div class="d">今日變化 / normalized</div></div>
            <div class="mini-kpi"><div class="k">1W / 1M</div><div class="v">${fmtPctPoint(ret1w, 1)} / ${fmtPctPoint(ret1m, 1)}</div><div class="d">短期表現</div></div>
            <div class="mini-kpi"><div class="k">3M / 12M</div><div class="v">${fmtPctPoint(ret3m, 1)} / ${fmtPctPoint(ret12m, 1)}</div><div class="d">中長期表現</div></div>
            <div class="mini-kpi"><div class="k">Volume / Position</div><div class="v">${volumeRatio === null ? "--" : fmtNum(volumeRatio, 2) + "x"}</div><div class="d">12M position：${pos12m === null ? "--" : fmtPct(pos12m)}</div></div>
          </div>

          ${renderPriceChart(d)}
        </div>

        <div class="mm-right-decision-stack">
          ${renderFinalBox(d)}
          ${renderForecastPlaceholder(d)}
          ${renderM6ForecastBar(d)}
        </div>
      </div>
    `;
  }

  function tradingViewSymbol(symbol, runtime = {}, m1 = {}, m7 = {}) {
    const sym = normalizeSymbol(symbol);
    const exchange = String(
      runtime.exchange ||
      runtime.market ||
      m1.exchange ||
      m7.exchange ||
      ""
    ).toUpperCase();

    if (exchange.includes("NYSE")) return `NYSE:${sym}`;
    if (exchange.includes("AMEX")) return `AMEX:${sym}`;
    if (exchange.includes("NASDAQ")) return `NASDAQ:${sym}`;

    const nyse = new Set([
      "TSM","ORCL","CRM","NOW","SNOW","DDOG","PLD","LLY","HPQ","NKE","GEV","VST",
      "AAL","CCL","BAC","C","JPM","SOFI"
    ]);

    if (sym.includes(".")) return sym;
    return `${nyse.has(sym) ? "NYSE" : "NASDAQ"}:${sym}`;
  }

  function renderPriceChart(d) {
    const tvSymbol = tradingViewSymbol(d.symbol, d.runtime, d.m1, d.m7);
    const chartUrl =
      "https://s.tradingview.com/widgetembed/?" +
      [
        "hideideas=1",
        "overrides=%7B%7D",
        "enabled_features=%5B%5D",
        "disabled_features=%5B%5D",
        "locale=zh_TW",
        "utm_source=daichungwang-wq.github.io",
        "utm_medium=widget",
        "utm_campaign=chart",
        "utm_term=" + encodeURIComponent(tvSymbol),
        "symbol=" + encodeURIComponent(tvSymbol),
        "interval=D",
        "range=12M",
        "hidesidetoolbar=1",
        "symboledit=0",
        "saveimage=0",
        "toolbarbg=f1f3f6",
        "studies=%5B%5D",
        "theme=light",
        "style=1",
        "timezone=Asia%2FTaipei",
        "withdateranges=1",
        "hidevolume=0",
        "allow_symbol_change=0",
        "details=0",
        "calendar=0",
        "hotlist=0"
      ].join("&");

    return `
      <div class="mm-price-chart">
        <div class="mm-chart-head">
          <div>
            <div class="mm-chart-title">Price Chart / 股價圖</div>
            <div class="mm-chart-sub">${esc(tvSymbol)} · 12M daily chart · TradingView widget</div>
          </div>
          <a class="btn" target="_blank" rel="noopener" href="https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol)}">Open Chart</a>
        </div>
        <iframe
          title="${esc(d.symbol)} price chart"
          src="${chartUrl}"
          loading="lazy"
          referrerpolicy="origin"
          style="width:100%;height:320px;border:0;border-radius:16px;background:#fff;"
        ></iframe>
      </div>
    `;
  }

  function getM6PriceRange(m6, fairPrice = null) {
    if (!m6) return null;

    const fair = firstNum(fairPrice);
    const today = firstNum(m6.today_price, m6.price, m6.current_price);
    const f1d = firstNum(getM6Final(m6, "1d").weighted_price_final);
    const f1w = firstNum(getM6Final(m6, "1w").weighted_price_final);
    const f1m = firstNum(getM6Final(m6, "1m").weighted_price_final);
    const before1m = firstNum(getM6BeforeDecision(m6, "1m").weighted_price);

    const prices = [today, f1d, f1w, f1m, before1m, fair].filter(v => v !== null);
    if (!prices.length) return null;

    const min = Math.min(...prices) * 0.98;
    const max = Math.max(...prices) * 1.02;

    function pos(v) {
      const n = safeNum(v);
      if (n === null || max === min) return 50;
      return 18 + ((n - min) / (max - min)) * 64;
    }

    return { today, f1d, f1w, f1m, before1m, fair, min, max, pos };
  }

  function renderM6ForecastBar(d) {
    const m6 = d.m6;
    const r = getM6PriceRange(m6, d.fairPrice);

    if (!r) {
      return renderPositionPanelFallback(d);
    }

    function marker(label, value, cls, labelPos = "top") {
      if (safeNum(value) === null) return "";
      const labelStyle = labelPos === "bottom" ? "bottom:8px;" : "top:8px;";
      return `
        <div class="mm-m6-forecast-marker ${cls}" style="left:${r.pos(value)}%;">
          <div class="mm-m6-marker-label" style="${labelStyle}">${esc(label)}</div>
        </div>
      `;
    }

    return `
      <div class="mm-m6-forecast-bar-wrap">
        <div class="mm-m6-forecast-bar-title">
          <span>M6 Forecast Bar / Price Forecast Position</span>
          <span>Before → 1D / 1W / 1M → Today</span>
        </div>
        <div class="mm-m6-forecast-bar">
          <div class="mm-m6-forecast-line"></div>
          ${marker("1D", r.f1d, "m7", "top")}
          ${marker("1W", r.f1w, "m1", "bottom")}
          ${marker("1M", r.f1m, "m7", "top")}
          ${safeNum(r.before1m) !== null ? `
            <div class="mm-m6-forecast-marker before" style="left:${r.pos(r.before1m)}%;">
              <div class="mm-m6-marker-label" style="bottom:8px;">Before</div>
            </div>
          ` : ""}
          ${safeNum(r.fair) !== null ? `
            <div class="mm-m6-forecast-marker fair" style="left:${r.pos(r.fair)}%;">
              <div class="mm-m6-marker-label" style="bottom:28px;">Fair</div>
            </div>
          ` : ""}
          <div class="mm-m6-forecast-marker today" style="left:${r.pos(r.today)}%;">
            <div class="mm-m6-marker-label">TODAY</div>
          </div>
        </div>
        <div class="mm-m6-forecast-bar-foot">
          <span>Today：${r.today === null ? "--" : "$" + fmtNum(r.today, 2)}</span>
          <span>Fair：${r.fair === null ? "--" : "$" + fmtNum(r.fair, 2)}</span>
          <span>1D：${r.f1d === null ? "--" : "$" + fmtNum(r.f1d, 2)}</span>
          <span>1M：${r.f1m === null ? "--" : "$" + fmtNum(r.f1m, 2)}</span>
        </div>
      </div>
    `;
  }

  function renderPositionPanelFallback(d) {
    return `
      <div class="range-wrap mm-right-position-panel">
        <div class="range-top">
          <span>Regression Reference / fallback</span>
          <span>Fair → Current</span>
        </div>
        <div class="range-label">
          <span>Fair / Regression：${fmtNum(d.fairPrice, 2)}</span>
          <span>Valuation Gap：${d.valuationGapPct === null ? "--" : fmtPct(d.valuationGapPct)}</span>
          <span>Confidence：${d.r2 === null ? "--" : "R² " + fmtNum(d.r2, 2)}</span>
        </div>
      </div>
    `;
  }


  function renderM6ModelTable(m6) {
    const oneMonthModels = m6 && m6.forecast && m6.forecast["1m"] && m6.forecast["1m"].price_models
      ? m6.forecast["1m"].price_models
      : {};
    const fitSummary = m6 && m6.debug && m6.debug.price_fit_summary ? m6.debug.price_fit_summary : {};

    const modelRows = ["linear", "quadratic", "log"].map(model => {
      const row = oneMonthModels[model] || {};
      const fit = fitSummary[model] || {};
      return `
        <tr>
          <td><b>${esc(model)}</b><br><span>Pure price / 1M</span></td>
          <td>${safeNum(row.raw_today_price) === null ? "--" : "$" + fmtNum(row.raw_today_price, 2)}</td>
          <td>${safeNum(row.raw_future_price) === null ? "--" : "$" + fmtNum(row.raw_future_price, 2)}</td>
          <td>${fmtNum(row.today_adjustment_factor, 6)}</td>
          <td>${safeNum(row.adjusted_price) === null ? "--" : "$" + fmtNum(row.adjusted_price, 2)}</td>
          <td>${safeNum(row.adjusted_upside_pct) === null ? "--" : fmtNum(row.adjusted_upside_pct, 2) + "%"}</td>
          <td>${fmtNum(firstNum(row.r2, fit.r2), 4)}</td>
          <td>${esc(row.status || fit.status || "--")}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="mm-forecast-table-wrap">
        <table class="mm-forecast-model-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Raw Today</th>
              <th>Raw Future 1M</th>
              <th>Today Bias Factor</th>
              <th>Adjusted 1M</th>
              <th>Adj Upside</th>
              <th>R²</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>${modelRows}</tbody>
        </table>
      </div>
    `;
  }

  function renderForecastPlaceholder(d) {
    const m6 = d.m6;

    if (!m6) {
      return `
        <div class="mm-forecast-panel">
          <div class="mm-forecast-head">
            <div>
              <div class="mm-forecast-title">M6 Price Forecast / 價格預測</div>
              <div class="mm-forecast-sub">尚未讀到 data/m6/price_forecast_debug.json 對應資料</div>
            </div>
            <span class="pill warn">No M6</span>
          </div>
          <div class="mm-forecast-note">請先執行 scripts/m6/build_price_forecast_debug.py 產生 data/m6/price_forecast_debug.json。</div>
        </div>
      `;
    }

    const f1d = getM6Final(m6, "1d");
    const f1w = getM6Final(m6, "1w");
    const f1m = getM6Final(m6, "1m");
    const b1d = getM6BeforeDecision(m6, "1d");
    const b1w = getM6BeforeDecision(m6, "1w");
    const b1m = getM6BeforeDecision(m6, "1m");
    const a1d = getM6DecisionAdjustment(m6, "1d");
    const a1w = getM6DecisionAdjustment(m6, "1w");
    const a1m = getM6DecisionAdjustment(m6, "1m");

    const mode = m6.decision_mode || (m6.flat && m6.flat.decision_mode) || "--";
    const label = m6.decision_label || (m6.flat && m6.flat.decision_label) || mode;
    const direction = m6.short_direction || (m6.flat && m6.flat.short_direction) || "--";
    const timing = m6.timing_structure || {};
    const fcnTiming = classifyFcnTiming(d);

    function forecastCard(title, finalObj, beforeObj, adjObj) {
      const price = firstNum(finalObj.weighted_price_final);
      const upside = firstNum(finalObj.weighted_upside_pct_final);
      const before = firstNum(beforeObj.weighted_price);
      const after = firstNum(adjObj.after_price, price);
      const beforeText = before === null ? "--" : `$${fmtNum(before, 2)}`;
      const afterText = after === null ? "--" : `$${fmtNum(after, 2)}`;

      return `
        <div class="mm-forecast-card">
          <div class="k">${esc(title)}</div>
          <div class="v">${price === null ? "--" : "$" + fmtNum(price, 2)}</div>
          <div class="d">
            upside：${upside === null ? "--" : (upside >= 0 ? "+" : "") + fmtNum(upside, 1) + "%"}<br>
            before：${beforeText}<br>
            after：${afterText}
          </div>
        </div>
      `;
    }

    return `
      <div class="mm-forecast-panel mm-forecast-panel-large">
        <div class="mm-forecast-head">
          <div>
            <div class="mm-forecast-title">M6 Price Forecast / FCN Allocation</div>
            <div class="mm-forecast-sub">v9.1：pure price 三模型 + timing A/B；MM 將 timing 轉成 FCN 投入比例。</div>
          </div>
          <span class="pill ${fcnTiming.tone}">${esc(fcnTiming.label)} / ${esc(fcnTiming.allocation)}</span>
        </div>

        <div class="mm-allocation-hero ${fcnTiming.tone}">
          <div>
            <div class="mm-allocation-k">Addable FCN Amount / 可再加碼金額</div>
            <div class="mm-allocation-v">${esc(buildFcnAllocationPlan(d).available_text)}</div>
            <div class="mm-allocation-d">單股上限 ${esc(buildFcnAllocationPlan(d).cap_text)} − fcn_pool已投資 ${esc(buildFcnAllocationPlan(d).invested_text)}；暫不扣 M6 股票庫存。</div>
          </div>
          <div class="mm-allocation-side">
            <div class="mm-allocation-k">Today Suggested Amount / 今日建議金額</div>
            <div class="mm-allocation-side-v">${esc(buildFcnAllocationPlan(d).daily_text)}</div>
            <div class="mm-allocation-d">${esc(buildFcnAllocationPlan(d).daily_suggested.bucket_label)}；區間 USD 0~50,000，常態 USD 20,000（約70%）。</div>
          </div>
        </div>

        <div class="mm-forecast-grid">
          ${forecastCard("明日 1D", f1d, b1d, a1d)}
          ${forecastCard("一周 1W", f1w, b1w, a1w)}
          ${forecastCard("一個月 1M", f1m, b1m, a1m)}
        </div>

        <div class="mm-forecast-note">
          <b>FCN Decision Note / 價格預測一句話：</b>${esc(buildDecisionCoreLine(d))} <b>FCN View：</b>${esc(buildFcnAction(d))}
        </div>

        <details class="mm-forecast-detail">
          <summary>回歸線 / Timing 明細說明（展開）</summary>
          <div class="mm-forecast-basis-box">
            <div class="mm-forecast-basis-item">
              <div class="k">Today Price / 今日價格</div>
              <div class="v">$${fmtNum(m6.today_price)}</div>
              <div class="d">M6 所有 upside 都以 today_price 為基準。</div>
            </div>
            <div class="mm-forecast-basis-item">
              <div class="k">Decision Mode / 短線狀態</div>
              <div class="v">${esc(label)}</div>
              <div class="d">Direction：${esc(direction)}；A=盤整/不明，B=短線方向明確。</div>
            </div>
          </div>

          <div class="mm-forecast-detail-grid">
            <div class="mm-forecast-detail-card">
              <div class="result-title">Timing Structure</div>
              <div class="result-sub">
                1D / 1W / 1M raw：${fmtNum(timing.raw_returns && timing.raw_returns.ret_1d_pct, 2)}% /
                ${fmtNum(timing.raw_returns && timing.raw_returns.ret_1w_pct, 2)}% /
                ${fmtNum(timing.raw_returns && timing.raw_returns.ret_1m_pct, 2)}%<br>
                Daily norm：${fmtNum(timing.daily_normalized_returns && timing.daily_normalized_returns.ret_1d_daily_pct, 4)}% /
                ${fmtNum(timing.daily_normalized_returns && timing.daily_normalized_returns.ret_1w_daily_pct, 4)}% /
                ${fmtNum(timing.daily_normalized_returns && timing.daily_normalized_returns.ret_1m_daily_pct, 4)}%<br>
                Consistency：${fmtNum(timing.consistency_ratio, 4)}；
                Dispersion：${fmtNum(timing.dispersion, 6)}；
                Same sign：${esc(timing.same_sign)}
              </div>
            </div>
            <div class="mm-forecast-detail-card">
              <div class="result-title">Decision Rule</div>
              <div class="result-sub">
                ${esc(timing.rule || "M6 timing rule missing")}<br>
                MM FCN rule：下跌或回檔時提高 allocation；急漲時不追價。
              </div>
            </div>
          </div>

          ${renderM6ModelTable(m6)}
        </details>
      </div>
    `;
  }

  function renderFinalBox(d) {
    const timing = classifyFcnTiming(d);
    const plan = buildFcnAllocationPlan(d);
    const oneLine = buildDecisionCoreLine(d);
    const action = buildFcnAction(d);
    const tone = plan.over_limit ? "bad" : (plan.available <= 0 ? "warn" : timing.tone || d.final.status || "warn");

    return `
      <div class="mm-final-decision ${tone}">
        <div>
          <div class="mm-final-k">FINAL DECISION / FCN 決策一句話</div>
          <div class="mm-final-v">${esc(plan.cap_text)} <span>可投資FCN總金額</span></div>
          <div class="mm-final-d">${esc(oneLine)}</div>
        </div>
        <div class="mm-final-side">
          <div class="mm-final-side-k">FCN View / 可再加碼</div>
          <div class="mm-final-side-d">
            ${esc(action)}<br>
            <span style="font-size:11px;color:var(--muted);font-weight:900;">
              投資強度：${esc(plan.timing_strength)}｜fcn_pool已投資：${esc(plan.invested_text)}｜今日建議：${esc(plan.daily_text)}
            </span>
          </div>
        </div>
      </div>
    `;
  }

  function renderScoreGrid(d) {
    return `
      <div class="score-grid">
        <div class="score-box"><div class="k">M1 Score</div><div class="v">${fmtNum(d.m1Score, 2)}</div><div class="d">${d.m1.in_pool30 ? "Pool30" : d.m1.in_candidate ? "Candidate" : d.m1.in_universe ? "Universe" : "待入 Universe"} ｜ ${esc(d.m1.m1_source || "missing")}</div></div>
        <div class="score-box"><div class="k">M7 Score</div><div class="v">${fmtNum(d.m7Score, 2)}</div><div class="d">valuation + trend + structure</div></div>
        <div class="score-box"><div class="k">Valuation</div><div class="v">${fmtNum(d.valuationScore, 2)}</div><div class="d">gap：${d.valuationGapPct === null ? "--" : fmtPct(d.valuationGapPct)}</div></div>
        <div class="score-box"><div class="k">Trend</div><div class="v">${fmtNum(d.trendScore, 2)}</div><div class="d">R²：${fmtNum(d.r2, 2)}</div></div>
        <div class="score-box"><div class="k">Structure</div><div class="v">${fmtNum(d.structureScore, 2)}</div><div class="d">${esc(firstVal(d.m7.best_structure_model, d.m7.structure_model, "--"))}</div></div>
        <div class="score-box"><div class="k">Money</div><div class="v">${fmtNum(d.moneyScore, 2)}</div><div class="d">Timing：${fmtNum(d.timingScore, 2)}</div></div>
      </div>
    `;
  }


  function getWorstOfSymbol(row) {
    const basket = Array.isArray(row && row.basket) ? row.basket.map(normalizeSymbol) : [];
    let worstSymbol = "";
    let worstDist = Infinity;

    basket.forEach(sym => {
      const risk = getRowStockRisk(row, sym);
      const dist = safeNum(risk.dist_to_ki_pct, null);
      if (dist !== null && dist < worstDist) {
        worstDist = dist;
        worstSymbol = sym;
      }
    });

    return {
      symbol: worstSymbol,
      dist_to_ki_pct: Number.isFinite(worstDist) ? worstDist : null
    };
  }

  function utilizationStatus(utilPct) {
    const u = safeNum(utilPct, 0) || 0;
    if (u >= 100) return { label: "Over / Critical", status: "bad", note: "已達或超過單股上限，屬 critical anomaly。" };
    if (u > 90) return { label: "Too Hot", status: "bad", note: "投資水位過熱，不追滿，等待到期或提早出場釋放額度。" };
    if (u > 70) return { label: "High", status: "warn", note: "投資水位偏高，新單需保守。" };
    if (u >= 50) return { label: "Normal", status: "ok", note: "投資水位正常，可依 M6 timing 決定節奏。" };
    if (u < 30) return { label: "Low", status: "ok", note: "投資水位低，若 M1/M7/M6 支持可提高配置彈性。" };
    return { label: "Normal Low", status: "ok", note: "投資水位偏低到正常。" };
  }

  function riskStatusFromPressure(pressure) {
    const p = safeNum(pressure, 0) || 0;
    if (p >= 80) return { label: "Critical", status: "bad" };
    if (p >= 60) return { label: "High Risk", status: "bad" };
    if (p >= 40) return { label: "Risk", status: "warn" };
    if (p >= 20) return { label: "Watch", status: "warn" };
    return { label: "Safe", status: "ok" };
  }

  function buildM2L1Metrics(d) {
    const rows = getActiveFcnRows().filter(row => fcnRowHasSymbol(row, d.symbol));
    const cap = getFcnBaseCap(d).amount || 0;
    const totalAmt = sum(rows.map(getFHAmt));
    const totalCount = rows.length;

    let dangerAmt = 0, dangerCount = 0;
    let watchAmt = 0, watchCount = 0;
    let healthyAmt = 0, healthyCount = 0;
    let worstCount = 0, worstAmt = 0;
    let nearestKi = null;
    let nearestStrike = null;

    rows.forEach(row => {
      const amount = getFHAmt(row);
      const risk = getRowStockRisk(row, d.symbol);
      const worst = getWorstOfSymbol(row);

      if (worst.symbol === d.symbol) {
        worstCount += 1;
        worstAmt += amount;
      }

      if (risk.bucket === "danger") {
        dangerCount += 1;
        dangerAmt += amount;
      } else if (risk.bucket === "watch") {
        watchCount += 1;
        watchAmt += amount;
      } else {
        healthyCount += 1;
        healthyAmt += amount;
      }

      if (risk.dist_to_ki_pct !== null && (nearestKi === null || risk.dist_to_ki_pct < nearestKi)) nearestKi = risk.dist_to_ki_pct;
      if (risk.dist_to_strike_pct !== null && (nearestStrike === null || risk.dist_to_strike_pct < nearestStrike)) nearestStrike = risk.dist_to_strike_pct;
    });

    const riskWeightedAmt = dangerAmt + watchAmt * 0.5;
    const riskWeightedAmtRatio = totalAmt > 0 ? riskWeightedAmt / totalAmt : 0;
    const worstRatio = totalCount > 0 ? worstCount / totalCount : 0;
    const distanceFactor = nearestKi === null ? 0.25 : nearestKi <= 0 ? 1 : nearestKi <= 10 ? 0.9 : nearestKi <= 20 ? 0.7 : nearestKi <= 30 ? 0.5 : 0.3;
    const pressure = clamp((worstRatio * 0.45 + riskWeightedAmtRatio * 0.45 + (distanceFactor * 0.10)) * 100, 0, 100);
    const riskStatus = riskStatusFromPressure(pressure);

    const utilPct = cap > 0 ? (totalAmt / cap) * 100 : 0;
    const utilStatus = utilizationStatus(utilPct);

    return {
      rows,
      cap,
      total_amt: totalAmt,
      total_count: totalCount,
      danger_amt: dangerAmt,
      danger_count: dangerCount,
      watch_amt: watchAmt,
      watch_count: watchCount,
      healthy_amt: healthyAmt,
      healthy_count: healthyCount,
      worst_count: worstCount,
      worst_amt: worstAmt,
      nearest_ki_pct: nearestKi,
      nearest_strike_pct: nearestStrike,
      worst_pressure_pct: pressure,
      worst_status: riskStatus,
      utilization_pct: utilPct,
      utilization_status: utilStatus
    };
  }

  function orderLabelForDecision(plan) {
    const raw = String(plan.daily_suggested && plan.daily_suggested.bucket_label || "標準單");
    if (raw.includes("保守") || raw.includes("試單")) return "保守單";
    if (raw.includes("最大") || raw.includes("積極")) return "積極單";
    if (raw.includes("不下單")) return "不下單";
    return "標準單";
  }

  function buildDecisionOutputText(d, m2Metric, plan) {
    const orderLabel = orderLabelForDecision(plan);
    const headline = plan.daily_suggested && plan.daily_suggested.amount > 0
      ? `可列 FCN 候選，但今日只做「${orderLabel}」`
      : "列入觀察，但今日不新增同底層 FCN";

    const util = m2Metric.utilization_pct;
    const utilText = util === null ? "--" : `${fmtNum(util, 1)}%（${m2Metric.utilization_status.label}）`;
    const m6Timing = classifyFcnTiming(d);
    const mainLine = `${d.symbol}｜${buildM1Text(d)}，${buildM7Text(d)}，M6${m6Timing.label}。`;
    const caution = `但 M2 投資水位已達 ${utilText}，因此不追滿。`;

    return {
      headline,
      order_label: orderLabel,
      main_line: mainLine,
      caution,
      strategy: "低 strike + 收息優先",
      news_placeholder: "News Outlook：預留 analyst latest update / stock news / macro AI trend 接口。"
    };
  }

  function buildL1Factors(d) {
    const m2Metric = buildM2L1Metrics(d);
    const plan = buildFcnAllocationPlan(d);
    const qualityLevel = getScoreLevel(d.m1Score, 8, 7);
    const valuationLevel = getValuationLevel(d.valuationGapPct, d.valuationScore);
    const trendLevel = getTrendLevel(d.trendScore, d.r2);

    return [
      {
        key: "M1 Quality",
        zh: "股票品質",
        value: d.m1Score === null ? "--" : fmtNum(d.m1Score, 2),
        detail: qualityLevel.detail,
        status: qualityLevel.status,
        bar: scoreToBar(d.m1Score),
        source: "M1"
      },
      {
        key: "Valuation",
        zh: "估值位置",
        value: d.valuationGapPct === null ? (d.valuationScore === null ? "--" : fmtNum(d.valuationScore, 2)) : fmtPct(d.valuationGapPct),
        detail: valuationLevel.detail,
        status: valuationLevel.status,
        bar: valuationToBar(d.valuationGapPct, d.valuationScore),
        source: "M7"
      },
      {
        key: "Trend",
        zh: "趨勢品質",
        value: d.trendScore === null ? "--" : fmtNum(d.trendScore, 2),
        detail: trendLevel.detail,
        status: trendLevel.status,
        bar: scoreToBar(d.trendScore),
        source: "M7"
      },
      {
        key: "M2 Worst-of Risk",
        zh: "Worst-of 壓力",
        value: `${m2Metric.worst_count}/${m2Metric.total_count}`,
        detail: `積極處理 ${m2Metric.danger_count}檔 / ${fmtUsd(m2Metric.danger_amt, 0)}；持續追蹤 ${m2Metric.watch_count}檔 / ${fmtUsd(m2Metric.watch_amt, 0)}；最近KI ${m2Metric.nearest_ki_pct === null ? "--" : fmtPctPoint(m2Metric.nearest_ki_pct, 1)}`,
        status: m2Metric.worst_status.status,
        bar: m2Metric.worst_pressure_pct,
        source: "M2"
      },
      {
        key: "M2 Utilization",
        zh: "投資水位",
        value: fmtPctPoint(m2Metric.utilization_pct, 1),
        detail: `已投資 ${fmtUsd(m2Metric.total_amt, 0)} / 上限 ${fmtUsd(m2Metric.cap, 0)}；${m2Metric.utilization_status.note}`,
        status: m2Metric.utilization_status.status,
        bar: m2Metric.utilization_pct,
        source: "M2"
      },
      {
        key: "CC Source",
        zh: "資料可信度",
        value: d.cc.text,
        detail: d.cc.note,
        status: d.cc.grade === "A" || d.cc.grade === "B" ? "ok" : d.cc.grade === "C" ? "warn" : "bad",
        bar: Math.round(d.cc.score * 100),
        source: "CC"
      }
    ];
  }

  function renderDecisionOutput(d) {
    const m2Metric = buildM2L1Metrics(d);
    const plan = buildFcnAllocationPlan(d);
    const out = buildDecisionOutputText(d, m2Metric, plan);
    const tone = plan.daily_suggested && plan.daily_suggested.amount <= 0 ? "warn" : m2Metric.utilization_status.status;

    return `
      <details class="mm-engine-result ${tone} mm-decision-output" open>
        <summary>
          <span>
            <b>Decision Output</b>
            <em>${esc(out.headline)}</em>
          </span>
          <i>展開 / 收合</i>
        </summary>
        <div class="mm-decision-output-body">
          <p>${esc(out.main_line)}</p>
          <p>${esc(out.caution)}</p>
          <div class="mm-decision-action-list">
            <div>👉 今日建議：<b>${esc(plan.daily_text)}</b>（${esc(out.order_label)}）</div>
            <div>👉 剩餘額度：<b>${esc(plan.available_text)}</b></div>
            <div>👉 策略：<b>${esc(out.strategy)}</b></div>
          </div>
          <details class="mm-news-outlook">
            <summary>News Outlook / Analyst / Macro AI Trend（預留）</summary>
            <div>${esc(out.news_placeholder)}</div>
          </details>
        </div>
      </details>
    `;
  }

  function renderL1(d) {
    const l1Factors = buildL1Factors(d);
    return `
      <section class="mm-decision-engine">
        <div class="mm-layer-title">
          <div>
            <h3>L1 Decision Engine / 圖像化決策引擎</h3>
            <p>M1 / M7 / M2 / CC 分層輸入；M2 拆成 Worst-of Risk 與 Utilization，最後輸出可執行的 FCN 決策。</p>
          </div>
          <span class="pill ${d.final.status}">${esc(d.final.label)}</span>
        </div>

        <div class="mm-engine-flow mm-engine-flow-six">
          ${l1Factors.map(renderFactor).join("")}
        </div>

        <div class="mm-engine-arrow">→</div>

        ${renderDecisionOutput(d)}
      </section>
    `;
  }

  function renderFactor(f) {
    return `
      <div class="mm-factor ${f.status}">
        <div class="mm-factor-top">
          <div>
            <div class="mm-factor-k">${esc(f.key)}</div>
            <div class="mm-factor-zh">${esc(f.zh)}</div>
          </div>
          <span>${esc(f.source)}</span>
        </div>
        <div class="mm-factor-v">${esc(f.value)}</div>
        <div class="mm-factor-bar"><i style="width:${clamp(f.bar, 0, 100)}%"></i></div>
        <div class="mm-factor-d">${esc(f.detail)}</div>
      </div>
    `;
  }


  function fcnRowHasSymbol(row, symbol) {
    const sym = normalizeSymbol(symbol);
    const basket = Array.isArray(row && row.basket) ? row.basket.map(normalizeSymbol) : [];
    return basket.includes(sym) || normalizeSymbol(row && (row.symbol || row.ticker || row.underlying)) === sym;
  }

  function getRowBroker(row) {
    const raw = String(
      (row && (
        row.tw_bank ||
        row.broker ||
        row.broker_name ||
        row.bank_name ||
        row.source_bank ||
        row.custodian ||
        row.account ||
        row.bank ||
        "未分類"
      )) || "未分類"
    ).trim();

    const lower = raw.toLowerCase();
    const fcnId = String(row && row.fcn_id || "");

    if (raw.includes("富邦") || lower.includes("fubon") || fcnId.includes("富邦")) return "富邦";
    if (raw.includes("永豐") || lower.includes("sinopac") || lower.includes("sino pac") || fcnId.includes("永豐")) return "永豐";

    return raw || "未分類";
  }

  function getRowCurrentPrice(symbol) {
    const runtime = getRuntime(symbol);
    return firstNum(runtime.price, runtime.last_price, runtime.close, runtime.current_price, runtime.price_now);
  }

  function getRowStockRisk(row, symbol) {
    const sym = normalizeSymbol(symbol);
    const entry = firstNum(row && row.entry_prices && row.entry_prices[sym]);
    const now = getRowCurrentPrice(sym);
    const kiPct = firstNum(row && row.ki);
    const strikePct = firstNum(row && row.strike);
    const kiPrice = entry !== null && kiPct !== null ? entry * kiPct / 100 : null;
    const strikePrice = entry !== null && strikePct !== null ? entry * strikePct / 100 : null;
    const distKi = now !== null && kiPrice ? ((now - kiPrice) / kiPrice) * 100 : null;
    const distStrike = now !== null && strikePrice ? ((now - strikePrice) / strikePrice) * 100 : null;

    if (now !== null && kiPrice !== null && now < kiPrice) {
      return { bucket: "danger", label: "積極處理", dist_to_ki_pct: distKi, dist_to_strike_pct: distStrike };
    }
    if (now !== null && strikePrice !== null && now < strikePrice) {
      return { bucket: "watch", label: "持續追蹤", dist_to_ki_pct: distKi, dist_to_strike_pct: distStrike };
    }
    return { bucket: "healthy", label: "健康", dist_to_ki_pct: distKi, dist_to_strike_pct: distStrike };
  }

  function isMaturityZoneRow(row) {
    const days = daysToDate(row && (row.maturity_time || row.exit_time));
    return days !== null && days >= 0 && days <= 10;
  }

  function addBrokerBucket(target, bucket, amount) {
    if (!target[bucket]) target[bucket] = { amount: 0, count: 0 };
    target[bucket].amount += amount;
    target[bucket].count += 1;
  }

  function buildBrokerRiskBreakdown(rows, symbol) {
    const out = {};
    rows.forEach(row => {
      if (!fcnRowHasSymbol(row, symbol)) return;
      const broker = getRowBroker(row);
      const amount = getFHAmt(row);
      const risk = getRowStockRisk(row, symbol);
      if (!out[broker]) {
        out[broker] = {
          broker,
          amount: 0,
          count: 0,
          maturity: { amount: 0, count: 0 },
          danger: { amount: 0, count: 0 },
          watch: { amount: 0, count: 0 },
          healthy: { amount: 0, count: 0 }
        };
      }
      out[broker].amount += amount;
      out[broker].count += 1;
      if (isMaturityZoneRow(row)) addBrokerBucket(out[broker], "maturity", amount);
      addBrokerBucket(out[broker], risk.bucket, amount);
    });
    return Object.values(out).sort((a, b) => b.amount - a.amount);
  }

  function fmtAmtCount(obj) {
    const amount = obj && safeNum(obj.amount, 0) || 0;
    const count = obj && safeNum(obj.count, 0) || 0;
    return `<b>${fmtUsd(amount, 0)}</b><br><span>${fmtNum(count, 0)} 筆</span>`;
  }

  function renderLayerActions(actions = []) {
    if (!actions.length) return "";
    return `<span class="mm-layer-actions">${actions.map(a => `<a class="btn" href="${esc(a.href)}" onclick="event.stopPropagation()">${esc(a.label)}</a>`).join("")}</span>`;
  }

  function m1StatusText(d) {
    if (d.m1.in_pool30) return "Pool30";
    if (d.m1.in_candidate) return "Candidate";
    if (d.m1.in_universe) return "Universe";
    return "Not in Universe";
  }

  function renderCcPill(label, value, status = "ok") {
    return `<div class="mm-cc-pill ${status}"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
  }

  function renderL2(d) {
    const plan = buildFcnAllocationPlan(d);
    const rows = getActiveFcnRows().filter(row => fcnRowHasSymbol(row, d.symbol));
    const brokerBreakdown = buildBrokerRiskBreakdown(rows, d.symbol);

    const brokerRows = brokerBreakdown.length
      ? brokerBreakdown.map(x => `
          <tr>
            <td><b>${esc(x.broker)}</b></td>
            <td>${fmtAmtCount(x)}</td>
            <td>${fmtAmtCount(x.maturity)}</td>
            <td>${fmtAmtCount(x.danger)}</td>
            <td>${fmtAmtCount(x.watch)}</td>
            <td>${fmtAmtCount(x.healthy)}</td>
          </tr>
        `).join("")
      : `<tr><td colspan="6">No broker breakdown</td></tr>`;

    const fcnRows = rows.length
      ? rows.map(x => {
          const bank = getRowBroker(x);
          const basket = Array.isArray(x.basket) ? x.basket.join(" / ") : "--";
          const risk = getRowStockRisk(x, d.symbol);
          const maturity = isMaturityZoneRow(x) ? "到期專區" : "一般";
          return `
            <tr>
              <td><b>${esc(x.fcn_id || "--")}</b><br><span>${esc(bank)}</span></td>
              <td>${fmtUsd(getFHAmt(x), 0)}</td>
              <td>${esc(risk.label)}<br><span>KI ${risk.dist_to_ki_pct === null ? "--" : fmtPctPoint(risk.dist_to_ki_pct, 1)} / Strike ${risk.dist_to_strike_pct === null ? "--" : fmtPctPoint(risk.dist_to_strike_pct, 1)}</span></td>
              <td>${esc(maturity)}</td>
              <td>${esc(basket)}</td>
              <td>${esc(firstVal(x.rate, "--"))}%</td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="6">目前 fcn_pool 沒有此股票的 active FCN。</td></tr>`;

    return `
      <details open class="mm-m2-risk-detail">
        <summary>
          <span>L2 M2 Risk Breakdown / FCN 曝險風險</span>
          ${renderLayerActions([{ label: "Go M2", href: "../m2.html" }])}
        </summary>
        <div class="mm-detail-grid">
          <div class="mini-kpi"><div class="k">Active FCN Amount</div><div class="v">${fmtUsd(d.m2.fcn_amount_usd, 0)}</div><div class="d">同底層 active FCN 名目金額</div></div>
          <div class="mini-kpi"><div class="k">Active Count</div><div class="v">${fmtNum(d.m2.active_fcn_count, 0)}</div><div class="d">目前 fcn_pool 偵測到的 FCN 檔數</div></div>
          <div class="mini-kpi"><div class="k">Addable Amount</div><div class="v">${esc(plan.available_text)}</div><div class="d">單股上限 ${esc(plan.cap_text)} − 已投資 ${esc(plan.invested_text)}</div></div>
          <div class="mini-kpi"><div class="k">Today Suggested</div><div class="v">${esc(plan.daily_text)}</div><div class="d">${esc(plan.daily_suggested.bucket_label)}｜常態2萬，最高5萬</div></div>
        </div>

        <div class="mm-m2-analysis-box">
          <b>Analysis / 判讀：</b>${esc(buildM2Text(d))}；${esc(buildFcnAction(d))}<br>
          <span>資金水位：總預算 ${esc(fmtUsd(plan.portfolio_context.total_budget_usd, 0))}｜active FCN ${esc(fmtUsd(plan.portfolio_context.active_fcn_amt_usd, 0))}｜到期保留 ${esc(fmtUsd(plan.portfolio_context.maturity_reserved_usd, 0))}｜可用 ${esc(plan.portfolio_cash_text)}</span><br>
          <span>今日建議邏輯：${esc(plan.daily_suggested.reasons.join(" / "))}</span>
        </div>

        <details class="mm-m2-subdetail" open>
          <summary>Broker Breakdown / 銀行拆分</summary>
          <div class="table-wrap mm-small-table mm-broker-risk-table">
            <table>
              <thead>
                <tr>
                  <th>Broker</th>
                  <th>Amount / FCN筆數</th>
                  <th>到期專區</th>
                  <th>積極處理</th>
                  <th>持續追蹤</th>
                  <th>健康</th>
                </tr>
              </thead>
              <tbody>${brokerRows}</tbody>
            </table>
          </div>
        </details>

        <details class="mm-m2-subdetail">
          <summary>Related FCN List / 相關 FCN 清單</summary>
          <div class="table-wrap mm-small-table">
            <table>
              <thead><tr><th>FCN</th><th>Amount</th><th>Risk</th><th>Maturity</th><th>Basket</th><th>Rate</th></tr></thead>
              <tbody>${fcnRows}</tbody>
            </table>
          </div>
        </details>
      </details>
    `;
  }

  function renderL3(d) {
    return `
      <details open>
        <summary><span>L3 M7 Valuation / Trend / Structure</span>${renderLayerActions([{ label: "Go M7", href: "./m7.html" }, { label: "Formula Test", href: "./formula_test.html" }])}</summary>
        <div class="mm-detail-grid">
          <div class="mini-kpi"><div class="k">Fair Price</div><div class="v">${fmtNum(d.fairPrice, 2)}</div><div class="d">regression / anchor</div></div>
          <div class="mini-kpi"><div class="k">Valuation Gap</div><div class="v ${gapClass(d.valuationGapPct)}">${d.valuationGapPct === null ? "--" : fmtPct(d.valuationGapPct)}</div><div class="d">price vs fair price</div></div>
          <div class="mini-kpi"><div class="k">Trend Score</div><div class="v">${fmtNum(d.trendScore, 2)}</div><div class="d">linear / MA / acceleration</div></div>
          <div class="mini-kpi"><div class="k">Structure R²</div><div class="v">${fmtNum(d.r2, 2)}</div><div class="d">${esc(firstVal(d.m7.best_structure_model, d.m7.structure_model, "--"))}</div></div>
        </div>
        <div class="mm-trace">
          <div><b>M7 Score</b><span>${fmtNum(d.m7Score, 2)}</span></div>
          <div><b>Valuation</b><span>${fmtNum(d.valuationScore, 2)}</span></div>
          <div><b>Trend</b><span>${fmtNum(d.trendScore, 2)}</span></div>
          <div><b>Structure</b><span>${fmtNum(d.structureScore, 2)}</span></div>
          <div><b>Money</b><span>${fmtNum(d.moneyScore, 2)}</span></div>
          <div><b>Timing</b><span>${fmtNum(d.timingScore, 2)}</span></div>
        </div>
      </details>
    `;
  }

  function getEpsEngine(d) {
    return (d.m1 && d.m1.eps_engine) ||
           (d.m7 && d.m7.eps_engine) ||
           (d.eps && d.eps.eps_engine) ||
           {};
  }

  function fmtMaybe(v, digits = 2) {
    const n = safeNum(v);
    if (n === null) return "N/A";
    return fmtNum(n, digits);
  }

  function nullMeaning(v, labelIfNull = "N/A｜not used by current scoring path") {
    if (v === null || v === undefined || v === "") return labelIfNull;
    return String(v);
  }

  function renderProfessionalTextBlock(title, text, emptyText = "尚未建立此段專業資料。") {
    const t = cleanText(text);
    return `
      <div class="mm-pro-info-block">
        <div class="mm-pro-info-title">${esc(title)}</div>
        <div class="mm-pro-info-text">${esc(t || emptyText)}</div>
      </div>
    `;
  }

  function renderRiskOpportunity(ro) {
    if (!ro || typeof ro !== "object") return renderProfessionalTextBlock("Risk / Opportunity", "");
    const risks = Array.isArray(ro.risk) ? ro.risk : [];
    const ops = Array.isArray(ro.opportunity) ? ro.opportunity : [];
    return `
      <div class="mm-pro-info-block">
        <div class="mm-pro-info-title">Risk / Opportunity</div>
        <div class="mm-pro-two-col">
          <div><b>Risk</b>${risks.length ? risks.map(x => `<p>${esc(cleanText(x))}</p>`).join("") : "<p>尚未建立風險資料。</p>"}</div>
          <div><b>Opportunity</b>${ops.length ? ops.map(x => `<p>${esc(cleanText(x))}</p>`).join("") : "<p>尚未建立機會資料。</p>"}</div>
        </div>
      </div>
    `;
  }

  function renderRawJsonDetail(title, obj) {
    let txt = "{}";
    try { txt = JSON.stringify(obj || {}, null, 2); } catch (e) { txt = "{}"; }
    return `
      <details class="mm-raw-json-detail">
        <summary>${esc(title)}</summary>
        <pre>${esc(txt)}</pre>
      </details>
    `;
  }

  function renderL4(d) {
    const eps = getEpsEngine(d);
    const status = m1StatusText(d);
    const scoreStatus = d.m1Score !== null && d.m1Score >= 8 ? "ok" : d.m1Score !== null && d.m1Score >= 7 ? "warn" : "bad";
    const ccRank = firstVal(eps.cc_rank, d.m1.eps_coverage_grade, d.cc.grade, "--");
    const ccScore = firstNum(eps.cc_score, d.cc.score !== null ? d.cc.score * 10 : null);
    const epsLabel = firstVal(eps.cc_rank_label, eps.eps_status, d.cc.eps_status, "N/A");

    const runtimeScore = firstVal(eps.runtime_cc_score, d.m1.runtime_cc_score, null);
    const runtimeSource = firstVal(eps.runtime_fundamental_source, d.m1.runtime_fundamental_source, null);
    const globalSource = firstVal(eps.global_model_source, d.m1.global_model_source, null);
    const globalR2 = firstVal(eps.global_model_r2, d.m1.global_model_r2, null);

    const runtimeStatus = runtimeScore === null && runtimeSource === null
      ? "N/A｜not used by current scoring path"
      : `score ${fmtMaybe(runtimeScore)}｜${nullMeaning(runtimeSource, "source N/A")}`;
    const globalStatus = globalSource === null && globalR2 === null
      ? "N/A｜not used by current scoring path"
      : `${nullMeaning(globalSource, "source N/A")}｜R² ${fmtMaybe(globalR2)}`;

    const profile = d.profile || {};
    const companyOverview = pickText(d.m1.company_overview, d.m1.company_positioning, profile.company_overview, profile.company_positioning, profile.one_line, profile.summary);
    const customerSummary = pickText(d.m1.customer_analysis && d.m1.customer_analysis.summary, d.m1.customer_analysis, profile.customer_analysis && profile.customer_analysis.summary, profile.customer_analysis);
    const competitionSummary = pickText(d.m1.competition && d.m1.competition.summary, d.m1.competition, profile.competition && profile.competition.summary, profile.competition);
    const finalView = pickText(d.m1.final_view, d.m1.final_decision, profile.final_view, profile.final_decision, d.m1.valuation_and_timing && d.m1.valuation_and_timing.valuation_view);

    return `
      <details open class="mm-l4-quality-detail">
        <summary>
          <span>L4 M1 Score + CC Source / 股票品質與資料可信度</span>
          ${renderLayerActions([
            { label: "M1", href: "../m1.html" },
            { label: "M1 Test", href: "../m1_test.html" },
            { label: "Research", href: `../m1_new_stock.html?symbol=${encodeURIComponent(d.symbol)}` },
            { label: "M1 Competitive", href: "../m1_competitive.html" }
          ])}
        </summary>

        <div class="mm-l4-hero mm-l4-hero-four">
          <div class="mm-l4-score-card ${scoreStatus}">
            <div class="mm-l4-k">M1 Quality</div>
            <div class="mm-l4-big">${fmtNum(d.m1Score, 2)}</div>
            <div class="mm-l4-sub">
              ${esc(status)}｜Source：${esc(d.m1.m1_source || "missing")}｜Rank：${d.m1.rank ?? "--"}<br>
              Coverage：${fmtPct(d.cc.score)}
            </div>
          </div>
          <div class="mm-l4-score-card ${ccClass(String(ccRank).replace('CC-', ''))}">
            <div class="mm-l4-k">EPS Path</div>
            <div class="mm-l4-big small">CC ${fmtMaybe(ccScore, 1)}｜${esc(ccRank)}</div>
            <div class="mm-l4-sub">
              Path：${esc(epsLabel)}｜Coverage：${fmtPct(d.cc.score)}<br>
              2025 EPS：${fmtMaybe(eps.eps_2025, 2)}｜2026：${fmtMaybe(eps.eps_2026, 2)}｜2027：${fmtMaybe(eps.eps_2027, 2)}
            </div>
          </div>
          <div class="mm-l4-score-card neutral">
            <div class="mm-l4-k">Runtime</div>
            <div class="mm-l4-big small">${esc(nullMeaning(runtimeScore, "N/A"))}</div>
            <div class="mm-l4-sub">
              ${esc(runtimeStatus)}<br>
              runtime_cc_score：${esc(nullMeaning(runtimeScore, "N/A"))}
            </div>
          </div>
          <div class="mm-l4-score-card neutral">
            <div class="mm-l4-k">Global</div>
            <div class="mm-l4-big small">${esc(nullMeaning(globalSource, "N/A"))}</div>
            <div class="mm-l4-sub">
              ${esc(globalStatus)}<br>
              global_model_source：${esc(nullMeaning(globalSource, "N/A"))}
            </div>
          </div>
        </div>

        <details class="mm-m2-subdetail" open>
          <summary>Source Layer Detail / 個股專業訊息</summary>
          <div class="mm-pro-info-grid">
            ${renderProfessionalTextBlock("Company Positioning", companyOverview)}
            ${renderProfessionalTextBlock("Customer Analysis", customerSummary)}
            ${renderProfessionalTextBlock("Competition", competitionSummary)}
            ${renderRiskOpportunity(d.m1.risk_opportunity || profile.risk_opportunity)}
            ${renderProfessionalTextBlock("Final View", finalView)}
          </div>
        </details>

        <details class="mm-m2-subdetail">
          <summary>Raw M1 Score Fields / 原始資料欄位</summary>
          ${renderRawJsonDetail("eps_engine", eps)}
          ${renderRawJsonDetail("competitive_scope", d.m1.competitive_scope)}
          ${renderRawJsonDetail("source_trace", d.m1.source_trace)}
          ${renderRawJsonDetail("problem_flags", d.m1.problem_flags)}
          ${renderRawJsonDetail("breakdown", d.m1.breakdown)}
        </details>
      </details>
    `;
  }

  function retClass(v) {
    const n = safeNum(v);
    if (n === null) return "";
    return n >= 0 ? "mm-pos" : "mm-neg";
  }

  function gapClass(v) {
    const n = safeNum(v);
    if (n === null) return "";
    if (n > 15) return "mm-neg";
    if (n < -10) return "mm-pos";
    return "";
  }

  function ccClass(grade) {
    if (grade === "A" || grade === "B") return "ok";
    if (grade === "C") return "warn";
    return "bad";
  }

  function styleBlock() {
    return `
      <style>
        .mm-c1-enhanced{padding:18px}
        .mm-final-decision{
          display:grid;grid-template-columns:1.1fr .9fr;gap:10px;
          padding:14px;border-radius:18px;border:1px solid var(--line);
          background:#f8fbff;margin-bottom:10px
        }
        .mm-final-decision.ok{background:var(--good-bg);border-color:#ccead9}
        .mm-final-decision.warn{background:var(--warn-bg);border-color:#f1dfb5}
        .mm-final-decision.bad{background:var(--bad-bg);border-color:#f0cfcf}
        .mm-final-k,.mm-final-side-k{font-size:11px;color:var(--muted);font-weight:900}
        .mm-final-v{font-size:26px;font-weight:1000;margin-top:4px;line-height:1.1}
        .mm-final-v span{font-size:14px;margin-left:6px}
        .mm-final-d,.mm-final-side-d{font-size:12px;line-height:1.55;color:#334155;margin-top:6px;font-weight:750}
        .mm-final-side{background:rgba(255,255,255,.58);border:1px solid rgba(255,255,255,.75);border-radius:14px;padding:10px}
        .mm-price-chart{
          margin-top:14px;border:1px solid #dfeaf5;border-radius:18px;
          background:#fff;padding:12px;box-shadow:0 8px 20px rgba(16,24,40,.035)
        }
        .mm-chart-head{display:flex;justify-content:space-between;gap:10px;align-items:center;margin-bottom:10px}
        .mm-chart-title{font-size:14px;font-weight:1000}
        .mm-chart-sub{font-size:11px;color:var(--muted);margin-top:3px;font-weight:750}
        .mm-right-decision-stack{display:flex;flex-direction:column;gap:10px}
        .mm-right-position-panel{margin-top:0}
        .mm-forecast-panel{
          border:1px solid #dfeaf5;border-radius:18px;background:#fff;
          padding:13px;box-shadow:0 8px 20px rgba(16,24,40,.035)
        }
        .mm-forecast-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:10px}
        .mm-forecast-title{font-size:14px;font-weight:1000}
        .mm-forecast-sub{font-size:11px;color:var(--muted);margin-top:3px;font-weight:750;line-height:1.45}
        .mm-forecast-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
        .mm-forecast-card{border:1px solid #e4edf6;border-radius:14px;background:#f8fbff;padding:10px}
        .mm-forecast-card .k{font-size:11px;color:var(--muted)}
        .mm-forecast-card .v{font-size:20px;font-weight:1000;margin-top:5px}
        .mm-forecast-card .d{font-size:11px;color:var(--muted);line-height:1.35;margin-top:4px}
        .mm-forecast-note{font-size:11px;color:#475467;line-height:1.5;margin-top:9px;background:#f8fafc;border:1px dashed #d8e4ef;border-radius:12px;padding:8px}
        .mm-forecast-panel-large{padding:15px}
        .mm-allocation-hero{
          display:grid;grid-template-columns:1.05fr .95fr;gap:10px;
          border:1px solid #dfeaf5;border-radius:16px;padding:12px;margin:8px 0 12px;
          background:#f8fbff
        }
        .mm-allocation-hero.ok{background:var(--good-bg);border-color:#ccead9}
        .mm-allocation-hero.warn{background:var(--warn-bg);border-color:#f1dfb5}
        .mm-allocation-hero.bad{background:var(--bad-bg);border-color:#f0cfcf}
        .mm-allocation-k{font-size:11px;color:var(--muted);font-weight:900}
        .mm-allocation-v{font-size:28px;font-weight:1000;margin-top:4px;line-height:1.08}
        .mm-allocation-d{font-size:12px;line-height:1.55;color:#334155;margin-top:6px;font-weight:750}
        .mm-allocation-side{
          background:rgba(255,255,255,.58);border:1px solid rgba(255,255,255,.75);border-radius:14px;padding:10px
        }
        .mm-allocation-side-v{font-size:17px;font-weight:1000;margin-top:4px}
        .mm-forecast-detail{
          margin-top:9px;border:1px solid #e4edf6;border-radius:12px;background:#fff;padding:8px 10px
        }
        .mm-forecast-detail summary{cursor:pointer;font-size:12px;font-weight:900;color:#475467}
        .mm-forecast-detail .mm-forecast-note{margin-top:8px}

        .mm-m6-forecast-bar-wrap{
          border:1px solid #dbe7f0;border-radius:18px;background:linear-gradient(180deg,#ffffff 0%,#f8fbff 100%);
          padding:12px;margin-top:0;box-shadow:0 8px 20px rgba(16,24,40,.035)
        }
        .mm-m6-forecast-bar-title{
          display:flex;justify-content:space-between;gap:10px;
          font-size:12px;color:var(--muted);font-weight:900;margin-bottom:8px
        }
        .mm-m6-forecast-bar{
          position:relative;height:88px;border-radius:16px;border:1px solid #dbe7f0;
          background:linear-gradient(180deg,#ffffff 0%,#f8fbff 100%);overflow:hidden
        }
        .mm-m6-forecast-line{
          position:absolute;left:18px;right:18px;top:44px;height:6px;border-radius:999px;background:#dbeafe
        }
        .mm-m6-forecast-marker{
          position:absolute;top:0;width:1px;height:88px;background:#94a3b8
        }
        .mm-m6-forecast-marker .mm-m6-marker-label{
          position:absolute;left:50%;transform:translateX(-50%);white-space:nowrap;
          font-size:10px;font-weight:1000;padding:2px 6px;border-radius:999px;border:1px solid #dbe7f0;background:#fff
        }
        .mm-m6-forecast-marker.m1 .mm-m6-marker-label{color:#1d4ed8;background:#eff6ff;border-color:#bfdbfe}
        .mm-m6-forecast-marker.m7 .mm-m6-marker-label{color:#166534;background:#f0fdf4;border-color:#bbf7d0}
        .mm-m6-forecast-marker.before{background:#f97316}
        .mm-m6-forecast-marker.before .mm-m6-marker-label{color:#9a3412;background:#fff7ed;border-color:#fed7aa}
        .mm-m6-forecast-marker.fair{background:#2563eb}
        .mm-m6-forecast-marker.fair .mm-m6-marker-label{color:#1d4ed8;background:#eff6ff;border-color:#bfdbfe}
        .mm-m6-forecast-marker.today{width:3px;background:#111827}
        .mm-m6-forecast-marker.today .mm-m6-marker-label{top:33px;color:#111827;background:#fff;border-color:#111827}
        .mm-m6-forecast-bar-foot{
          display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px;
          font-size:11px;color:var(--muted);font-weight:850
        }
        .mm-forecast-basis-box{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 12px}
        .mm-forecast-basis-item,.mm-forecast-detail-card{
          border:1px solid #dbe7f0;border-radius:14px;padding:10px;background:#fff
        }
        .mm-forecast-basis-item .k{font-size:11px;color:var(--muted);font-weight:900;margin-bottom:4px}
        .mm-forecast-basis-item .v{font-size:18px;color:#0f172a;font-weight:1000}
        .mm-forecast-basis-item .d,.mm-forecast-detail-card .result-sub{
          font-size:11px;color:var(--muted);line-height:1.55;margin-top:4px
        }
        .mm-forecast-detail-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}
        .mm-forecast-detail-card .result-title{font-size:13px;font-weight:1000;color:#334155;margin-bottom:6px}
        .mm-forecast-table-wrap{overflow:auto;border:1px solid #e4edf6;border-radius:12px;background:#fff}
        .mm-forecast-model-table{width:100%;border-collapse:collapse;font-size:11px;min-width:760px}
        .mm-forecast-model-table th,.mm-forecast-model-table td{
          border-bottom:1px solid #eef2f7;padding:7px 6px;text-align:left;vertical-align:top
        }
        .mm-forecast-model-table th{background:#f8fbff;color:var(--muted);font-weight:1000}
        .mm-forecast-model-table tbody tr{background:#f0fdf4}
        .mm-forecast-model-table span{color:var(--muted);font-size:10px}

        .mm-decision-engine{
          margin-top:18px;border:1px solid #dfeaf5;border-radius:20px;
          background:linear-gradient(180deg,#fbfdff,#f6f9fd);padding:14px
        }
        .mm-layer-title{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:12px}
        .mm-layer-title h3{margin:0;font-size:17px}
        .mm-layer-title p{margin:5px 0 0;color:var(--muted);font-size:12px;line-height:1.5}
        .mm-engine-flow{display:grid;grid-template-columns:repeat(6,minmax(130px,1fr));gap:10px}
        .mm-factor{border:1px solid #e4edf6;border-radius:16px;background:#fff;padding:12px;min-height:154px}
        .mm-factor.ok{border-color:#ccead9;background:#fbfffd}
        .mm-factor.warn{border-color:#f1dfb5;background:#fffdf8}
        .mm-factor.bad{border-color:#f0cfcf;background:#fffafa}
        .mm-factor-top{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}
        .mm-factor-top span{font-size:10px;font-weight:900;color:#667085;background:#f2f4f7;border-radius:999px;padding:4px 7px}
        .mm-factor-k{font-size:12px;font-weight:1000}
        .mm-factor-zh{font-size:11px;color:var(--muted);margin-top:2px}
        .mm-factor-v{font-size:24px;font-weight:1000;margin-top:12px}
        .mm-factor-bar{height:8px;border-radius:999px;background:#edf2f7;overflow:hidden;margin:9px 0}
        .mm-factor-bar i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#88c7ff,#2f80ed)}
        .mm-factor-d{font-size:12px;line-height:1.45;color:#344054;font-weight:700}
        .mm-engine-arrow{text-align:center;font-size:24px;font-weight:1000;color:#64748b;margin:10px 0 6px}
        .mm-engine-result{border-radius:16px;padding:13px;border:1px solid var(--line);background:#fff}
        .mm-engine-result.ok{background:var(--good-bg);border-color:#ccead9}
        .mm-engine-result.warn{background:var(--warn-bg);border-color:#f1dfb5}
        .mm-engine-result.bad{background:var(--bad-bg);border-color:#f0cfcf}
        .mm-engine-result-k{font-size:11px;color:var(--muted);font-weight:900}
        .mm-engine-result-v{font-size:20px;font-weight:1000;margin-top:4px}
        .mm-engine-result-d{font-size:12px;line-height:1.55;margin-top:5px;font-weight:750}
        .mm-decision-output{padding:0;overflow:hidden}
        .mm-decision-output summary{
          cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:10px;align-items:center;
          padding:13px;font-weight:900
        }
        .mm-decision-output summary::-webkit-details-marker{display:none}
        .mm-decision-output summary span{display:flex;flex-direction:column;gap:4px}
        .mm-decision-output summary em{font-style:normal;font-size:18px;color:#0f172a}
        .mm-decision-output summary i{font-style:normal;font-size:11px;color:var(--muted);border:1px solid #d8e4ef;border-radius:999px;padding:4px 8px;background:#fff}
        .mm-decision-output-body{padding:0 13px 13px;font-size:13px;line-height:1.7;font-weight:750;color:#334155}
        .mm-decision-output-body p{margin:7px 0}
        .mm-decision-action-list{margin-top:8px;border:1px dashed #d8e4ef;border-radius:14px;background:rgba(255,255,255,.72);padding:10px;line-height:1.75}
        .mm-news-outlook{margin-top:10px;border:1px solid #e4edf6;border-radius:12px;background:#fff;padding:8px 10px}
        .mm-news-outlook summary{padding:0;display:block;font-size:12px;color:#475467}
        .mm-news-outlook div{margin-top:8px;font-size:12px;color:var(--muted)}
        .mm-c1-layers{padding:0 18px 18px}
        .mm-detail-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:10px 0}
        .mm-small-table table{min-width:420px}
        .mm-trace{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin-top:10px}
        .mm-trace div{background:#fff;border:1px solid #e4edf6;border-radius:12px;padding:10px}
        .mm-trace b{display:block;font-size:11px;color:var(--muted)}
        .mm-trace span{display:block;font-size:18px;font-weight:1000;margin-top:4px}

        .mm-m2-risk-detail summary{display:flex;justify-content:space-between;align-items:center;gap:10px}
        .mm-summary-actions{display:inline-flex;gap:8px;align-items:center}
        .mm-m2-analysis-box{margin:10px 0;padding:10px 12px;border-radius:14px;background:#fffaf0;border:1px solid #f1dfb5;font-size:12px;line-height:1.6;color:#344054;font-weight:750}
        .mm-m2-analysis-box span{color:var(--muted);font-weight:800}
        .mm-m2-subdetail{margin-top:10px;border:1px solid #e4edf6;border-radius:12px;background:#fff;padding:8px 10px}
        .mm-m2-subdetail summary{cursor:pointer;font-size:12px;font-weight:900;color:#475467}

        .c1-details details>summary{display:flex;justify-content:space-between;align-items:center;gap:10px}
        .mm-layer-actions{display:inline-flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:flex-end}
        .mm-layer-actions .btn{font-size:11px;padding:6px 9px;border-radius:10px;background:#fff}
        .mm-broker-risk-table table{min-width:760px}
        .mm-broker-risk-table td span{font-size:11px;color:var(--muted);font-weight:800}
        .mm-broker-risk-table th:nth-child(4),.mm-broker-risk-table td:nth-child(4){background:#fff7f7}
        .mm-broker-risk-table th:nth-child(5),.mm-broker-risk-table td:nth-child(5){background:#fffdf2}
        .mm-broker-risk-table th:nth-child(6),.mm-broker-risk-table td:nth-child(6){background:#f7fff9}
        .mm-l4-quality-detail{background:linear-gradient(180deg,#f9fbff,#ffffff)!important}
        .mm-l4-hero{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin:10px 0}
        .mm-l4-hero-four{grid-template-columns:1fr 1.2fr 1fr 1fr}
        .mm-l4-score-card{border:1px solid #e4edf6;border-radius:16px;background:#fff;padding:14px;box-shadow:0 8px 18px rgba(16,24,40,.035)}
        .mm-l4-score-card.ok{background:var(--good-bg);border-color:#ccead9}
        .mm-l4-score-card.warn{background:var(--warn-bg);border-color:#f1dfb5}
        .mm-l4-score-card.bad{background:var(--bad-bg);border-color:#f0cfcf}
        .mm-l4-score-card.neutral{background:#f8fbff;border-color:#dfeaf5}
        .mm-pro-info-grid{display:grid;grid-template-columns:1fr;gap:10px;margin-top:10px}
        .mm-pro-info-block{border:1px solid #e4edf6;border-radius:14px;background:#fff;padding:12px}
        .mm-pro-info-title{font-size:12px;font-weight:1000;color:#334155;margin-bottom:6px}
        .mm-pro-info-text{font-size:12px;line-height:1.65;color:#334155;font-weight:700}
        .mm-pro-two-col{display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:12px;line-height:1.55;color:#334155}
        .mm-pro-two-col b{display:block;margin-bottom:4px;color:#0f172a}
        .mm-pro-two-col p{margin:4px 0}
        .mm-raw-json-detail{border:1px dashed #d8e4ef;border-radius:12px;background:#f8fafc;padding:8px 10px;margin-top:8px}
        .mm-raw-json-detail summary{font-size:12px;font-weight:900;cursor:pointer}
        .mm-raw-json-detail pre{white-space:pre-wrap;font-size:11px;line-height:1.45;color:#334155;max-height:260px;overflow:auto}
        .mm-l4-k{font-size:11px;color:var(--muted);font-weight:1000;text-transform:uppercase;letter-spacing:.02em}
        .mm-l4-big{font-size:30px;font-weight:1000;line-height:1.05;margin-top:7px;color:#0f172a}
        .mm-l4-big.small{font-size:20px;line-height:1.2;word-break:break-word}
        .mm-l4-sub{font-size:12px;line-height:1.5;color:#334155;font-weight:750;margin-top:7px}
        .mm-l4-pill-row{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:10px 0}
        .mm-cc-pill{border:1px solid #e4edf6;border-radius:14px;background:#fff;padding:10px}
        .mm-cc-pill span{display:block;font-size:11px;color:var(--muted);font-weight:900;margin-bottom:4px}
        .mm-cc-pill b{font-size:14px;color:#0f172a}
        .mm-cc-pill.ok{background:var(--good-bg);border-color:#ccead9}
        .mm-cc-pill.warn{background:var(--warn-bg);border-color:#f1dfb5}
        .mm-cc-pill.bad{background:var(--bad-bg);border-color:#f0cfcf}
        .mm-status-text.ok{color:var(--good);font-weight:1000}
        .mm-status-text.warn{color:var(--warn);font-weight:1000}
        .mm-status-text.bad{color:var(--bad);font-weight:1000}
        .mm-status-text.neutral{color:#475467;font-weight:900}
        .mm-pos{color:var(--good)!important}
        .mm-neg{color:var(--bad)!important}
        @media(max-width:1180px){
          .mm-l4-hero-four{grid-template-columns:1fr 1fr}
          .mm-pro-two-col{grid-template-columns:1fr}
          .mm-engine-flow{grid-template-columns:repeat(2,1fr)}
          .mm-detail-grid{grid-template-columns:repeat(2,1fr)}
          .mm-trace{grid-template-columns:repeat(3,1fr)}
          .mm-final-decision{grid-template-columns:1fr}
          .mm-forecast-grid{grid-template-columns:1fr}
          .mm-forecast-basis-box,.mm-forecast-detail-grid{grid-template-columns:1fr}
          .mm-m6-forecast-bar-foot{grid-template-columns:1fr 1fr}
          .mm-l4-hero,.mm-l4-pill-row{grid-template-columns:1fr}
        }
        @media(max-width:720px){
          .mm-l4-hero-four{grid-template-columns:1fr}
          .mm-engine-flow,.mm-detail-grid,.mm-trace{grid-template-columns:1fr}
        }
      </style>
    `;
  }


  function syncActionLinks(symbol) {
    const sym = normalizeSymbol(symbol || STATE.activeSymbol || DEFAULT_SYMBOL);
    const links = document.querySelectorAll("#c1-cockpit-shell .cockpit-links a");
    links.forEach(a => {
      const text = (a.textContent || "").toLowerCase();
      if (text.includes("research") || text.includes("m1 research")) {
        a.href = `../m1_new_stock.html?symbol=${encodeURIComponent(sym)}`;
      }
    });
  }


  /* -----------------------------
     Controls / init
  ----------------------------- */

  function populateSymbolSelect() {
    const sel = $("mm-c1-symbol-fallback");
    if (!sel) return;

    sel.innerHTML = STATE.stocks.map(s => {
      const selected = s === STATE.activeSymbol ? "selected" : "";
      return `<option value="${esc(s)}" ${selected}>${esc(s)}</option>`;
    }).join("");

    sel.onchange = () => {
      const input = $("mm-c1-search-fallback");
      if (input) input.value = sel.value;
      render(sel.value);
    };
  }

  function bindSearch() {
    const input = $("mm-c1-search-fallback");
    if (!input) return;

    input.value = STATE.activeSymbol;
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        const sym = normalizeSymbol(input.value);
        if (sym) {
          if (!STATE.stocks.includes(sym)) {
            STATE.stocks.push(sym);
            STATE.stocks.sort();
            populateSymbolSelect();
          }
          render(sym);
          const sel = $("mm-c1-symbol-fallback");
          if (sel) sel.value = sym;
        }
      }
    };
  }

  async function init(options = {}) {
    if (STATE.initialized && !options.force) return;
    STATE.initialized = true;

    STATE.activeSymbol = normalizeSymbol(options.symbol || STATE.activeSymbol || DEFAULT_SYMBOL);
    await loadData();

    populateSymbolSelect();
    bindSearch();
    render(STATE.activeSymbol);
  }


  /* -----------------------------
     MMUI compatibility guard
     Some versions of mm_dashboard_app.js call MMUI.updateDebugPanel().
     This module should not crash if that optional debug panel is absent.
  ----------------------------- */

  window.MMUI = window.MMUI || {};

  if (typeof window.MMUI.updateDebugPanel !== "function") {
    window.MMUI.updateDebugPanel = function updateDebugPanelSafe() {
      return null;
    };
  }

  if (typeof window.MMUI.setText !== "function") {
    window.MMUI.setText = function setTextSafe(id, value) {
      const el = document.getElementById(id);
      if (el) el.textContent = value == null ? "" : String(value);
    };
  }

  if (typeof window.MMUI.setHTML !== "function") {
    window.MMUI.setHTML = function setHTMLSafe(id, value) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = value == null ? "" : String(value);
    };
  }

  window.MMStockCockpit = {
    init,
    render,
    buildDecision,
    reload: async function(symbol = STATE.activeSymbol) {
      STATE.initialized = false;
      STATE.activeSymbol = normalizeSymbol(symbol || DEFAULT_SYMBOL);
      await init({ force: true, symbol: STATE.activeSymbol });
    },
    getState: () => STATE
  };

  // Compatibility alias for older MM dashboard app wiring.
  window.MMModuleCockpit = window.MMStockCockpit;

  document.addEventListener("DOMContentLoaded", () => {
    init({ symbol: DEFAULT_SYMBOL });
  });

})();

