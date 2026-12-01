/* Spartan OS 公开数据 — 异常标记规则
 * 与 anubis-nav 同一套默认阈值。要改门槛，只改下面这个对象。
 *
 * 基准：Asia/Shanghai 同一时刻窗口（通常 06:00 / 14:00 / 22:00）近 7 日，
 * 当前点不计入基准。
 * 异常：日变化绝对值超过 dailyAbsPct，或连续 streakRounds 轮相对各自的
 * 同时刻基准同向偏离，且每一轮绝对值都超过 streakAbsPct。
 * 未获取到 / null 不是异常。历史不够长则该规则不标记，也不补造历史。
 * 比较用严格大于（「超过」）。标记只影响页面，不改 data.json 的数字。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.SpartanAnomaly = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var ANOMALY_RULES = {
    dailyAbsPct: 20,
    streakRounds: 3,
    streakAbsPct: 10,
    baselineDays: 7,
    timezone: "Asia/Shanghai",
    slots: ["06:00", "14:00", "22:00"],
    /* 抓取时刻相对整点的容差。06:07、22:49 这类读数归到最近的档；超过则不算该档。 */
    slotToleranceMinutes: 180
  };

  function rulesNote(rules) {
    rules = rules || ANOMALY_RULES;
    return "规则与 anubis-nav 使用同一套默认阈值，只改 anomaly-rules.js 里的 ANOMALY_RULES。"
      + "基准是 " + rules.timezone + " 同一时刻窗口（抓取通常在 " + rules.slots.join("、") + "）近 " + rules.baselineDays + " 日的读数，当前这个点不放进基准。"
      + "日变化的绝对值超过 " + rules.dailyAbsPct + "%（dailyAbsPct），或者连续 " + rules.streakRounds + " 轮（streakRounds）相对各自的同时刻基准同向偏离，而且每一轮都超过 " + rules.streakAbsPct + "%（streakAbsPct），才标成异常。"
      + "未获取到和 null 不是异常。某一条规则要用的历史不够长，这条规则就不标记，也不补造历史。"
      + "标记只加在页面上，不改写 data.json 里的原始数字，也不构成投资建议。";
  }

  function finiteOrNull(value) {
    if (value == null) return null;
    if (typeof value === "string") {
      var text = value.trim();
      if (!text || text === "未获取到" || text === "null") return null;
      var parsed = Number(text);
      return Number.isFinite(parsed) ? parsed : null;
    }
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    return null;
  }

  function fmtSignedPct(value) {
    var n = Number(value);
    var sign = n > 0 ? "+" : "";
    return sign + n.toFixed(4) + "%";
  }

  function shanghaiParts(iso, timeZone) {
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    var fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || ANOMALY_RULES.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });
    var bag = {};
    fmt.formatToParts(date).forEach(function (part) { bag[part.type] = part.value; });
    var hour = Number(bag.hour);
    if (hour === 24) hour = 0;
    return {
      date: bag.year + "-" + bag.month + "-" + bag.day,
      hour: hour,
      minute: Number(bag.minute),
      ms: date.getTime()
    };
  }

  function slotTable(rules) {
    return rules.slots.map(function (label) {
      var bits = String(label).split(":");
      var hour = Number(bits[0]);
      var minute = Number(bits[1] || 0);
      return { label: label, minutes: hour * 60 + minute };
    });
  }

  function slotOf(iso, rules) {
    rules = rules || ANOMALY_RULES;
    if (!iso || !/T\d{2}:\d{2}|\s\d{2}:\d{2}/.test(String(iso))) return null;
    var parts = shanghaiParts(iso, rules.timezone);
    if (!parts) return null;
    var minutes = parts.hour * 60 + parts.minute;
    var best = null;
    var bestDist = Infinity;
    slotTable(rules).forEach(function (slot) {
      var dist = Math.abs(minutes - slot.minutes);
      dist = Math.min(dist, 24 * 60 - dist);
      if (dist < bestDist) {
        bestDist = dist;
        best = slot;
      }
    });
    if (!best || bestDist > rules.slotToleranceMinutes) return null;
    return best.label;
  }

  function previousDates(dateStr, count) {
    var bits = dateStr.split("-").map(Number);
    var cursor = Date.UTC(bits[0], bits[1] - 1, bits[2]);
    var out = [];
    for (var i = 1; i <= count; i += 1) {
      var dt = new Date(cursor - i * 86400000);
      var month = String(dt.getUTCMonth() + 1).padStart(2, "0");
      var day = String(dt.getUTCDate()).padStart(2, "0");
      out.push(dt.getUTCFullYear() + "-" + month + "-" + day);
    }
    return out;
  }

  function normalizePoint(point) {
    if (!point || typeof point !== "object") return null;
    var at = point.at || point.time || point.t;
    if (!at) return null;
    var ms = new Date(at).getTime();
    if (!Number.isFinite(ms)) return null;
    var raw = point.value != null ? point.value : point.v;
    return { at: String(at), ms: ms, value: finiteOrNull(raw) };
  }

  /* 可选历史，不写进发布端现有字段。没有 anomaly_history 时返回空数组。 */
  function seriesFor(data, id) {
    var raw = data && data.anomaly_history && data.anomaly_history[id];
    if (!Array.isArray(raw)) return [];
    return raw.map(normalizePoint).filter(Boolean).sort(function (a, b) { return a.ms - b.ms; });
  }

  function withSlot(points, rules) {
    return points.map(function (point) {
      var parts = shanghaiParts(point.at, rules.timezone);
      return {
        at: point.at,
        ms: point.ms,
        value: point.value,
        slot: slotOf(point.at, rules),
        date: parts ? parts.date : null
      };
    });
  }

  function baselineFor(points, atIso, slot, rules) {
    var current = shanghaiParts(atIso, rules.timezone);
    if (!current || !slot) return null;
    var wanted = previousDates(current.date, rules.baselineDays);
    var wantedSet = {};
    wanted.forEach(function (date) { wantedSet[date] = true; });
    var samples = points.filter(function (point) {
      return point.slot === slot && point.value != null && point.date && wantedSet[point.date];
    });
    var seen = {};
    samples.forEach(function (point) { seen[point.date] = true; });
    if (Object.keys(seen).length < rules.baselineDays) return null;
    var sum = samples.reduce(function (acc, point) { return acc + point.value; }, 0);
    return sum / samples.length;
  }

  function dailyFromSeries(points, rules) {
    if (!points.length) return null;
    var current = points[points.length - 1];
    if (current.value == null || !current.slot || !current.date) return null;
    var yesterday = previousDates(current.date, 1)[0];
    var candidates = points.filter(function (point) {
      return point !== current && point.slot === current.slot && point.value != null && point.date === yesterday;
    });
    if (!candidates.length) return null;
    var target = current.ms - 24 * 60 * 60 * 1000;
    candidates.sort(function (a, b) { return Math.abs(a.ms - target) - Math.abs(b.ms - target); });
    var prev = candidates[0];
    if (prev.value === 0) return null;
    return (current.value - prev.value) / Math.abs(prev.value) * 100;
  }

  function evaluateSeries(rawPoints, rules) {
    rules = rules || ANOMALY_RULES;
    var points = withSlot(rawPoints || [], rules).sort(function (a, b) { return a.ms - b.ms; });
    var result = { dailyPct: null, streakEvaluated: false, streakHit: false, devs: [] };
    if (!points.length) return result;
    result.dailyPct = dailyFromSeries(points, rules);
    if (points.length < rules.streakRounds) return result;
    var last = points.slice(-rules.streakRounds);
    if (last.some(function (point) { return point.value == null || !point.slot; })) return result;
    var devs = [];
    for (var i = 0; i < last.length; i += 1) {
      var base = baselineFor(points, last[i].at, last[i].slot, rules);
      if (base == null || base === 0) return result;
      devs.push((last[i].value - base) / Math.abs(base) * 100);
    }
    result.streakEvaluated = true;
    result.devs = devs;
    var up = devs.every(function (dev) { return dev > rules.streakAbsPct; });
    var down = devs.every(function (dev) { return dev < -rules.streakAbsPct; });
    result.streakHit = up || down;
    return result;
  }

  function blankMetric(id, label, kind) {
    return {
      id: id,
      label: label,
      anchor: id,
      kind: kind,
      value: null,
      dailyPct: null,
      dailySource: null,
      series: [],
      statusHint: null
    };
  }

  function levelMetric(data, id, label, value, dailyPct, dailySource) {
    var metric = blankMetric(id, label, "level");
    metric.value = value;
    metric.dailyPct = dailyPct;
    metric.dailySource = dailySource;
    metric.series = seriesFor(data, id);
    if (metric.value == null && metric.dailyPct == null && !metric.series.length) metric.statusHint = "missing";
    return metric;
  }

  function changeWindow(data, id, label, pct) {
    var metric = blankMetric(id, label, "change_window");
    metric.value = pct;
    metric.series = seriesFor(data, id);
    if (pct == null && !metric.series.length) metric.statusHint = "missing";
    return metric;
  }

  function hinted(id, label, hint) {
    var metric = blankMetric(id, label, hint);
    metric.statusHint = hint;
    return metric;
  }

  function aveSeries(data) {
    var direct = seriesFor(data, "ave_kline");
    if (direct.length) return direct;
    var candles = null;
    if (data && Array.isArray(data.klines)) candles = data.klines;
    else if (data && data.klines && Array.isArray(data.klines.candles)) candles = data.klines.candles;
    else if (data && data.ave_kline && Array.isArray(data.ave_kline.candles)) candles = data.ave_kline.candles;
    if (!candles) return [];
    return candles.map(function (candle) {
      return normalizePoint({
        at: candle.at || candle.time || candle.time_utc8 || candle.date,
        value: candle.value != null ? candle.value : (candle.c != null ? candle.c : candle.close)
      });
    }).filter(Boolean);
  }

  function metricsFromSnapshot(data) {
    var d = data && typeof data === "object" ? data : {};
    var rm = d.rm_price || {};
    var tvl = d.tvl || {};
    var llama = tvl.defillama_chain_anubis || {};
    var explorer = tvl.explorer || {};
    var dash = d.official_dashboard_last || tvl.spartan_dashboard_daily || {};
    var phalanx = tvl.phalanx_printed_tvl_usd || {};
    var bridge = d.bridge || {};
    var protocol = bridge.protocol_anubis_bridge || {};
    var pool = d.pool_depth || {};
    var whales = d.whales || {};
    var tier = (d.o2_tax || {}).current_tier || {};
    var list = [];

    list.push(levelMetric(d, "rm_price", "RM 价格", finiteOrNull(rm.onchain_implied_usdt_per_rm), finiteOrNull(rm.change_24h_pct_derived), "24小时变化"));
    list.push(changeWindow(d, "rm_change_7d", "RM 7日变化", finiteOrNull(rm.change_7d_pct_derived)));
    list.push(changeWindow(d, "rm_change_30d", "RM 30日变化", finiteOrNull(rm.change_30d_pct_derived)));

    var llamaCur = finiteOrNull(llama.value_usd);
    var llamaPrev = finiteOrNull(llama.prior_day_usd);
    var llamaPct = null;
    if (llamaCur != null && llamaPrev != null && llamaPrev !== 0) {
      llamaPct = (llamaCur - llamaPrev) / Math.abs(llamaPrev) * 100;
    }
    list.push(levelMetric(d, "tvl_defillama", "TVL（DefiLlama）", llamaCur, llamaPct, "较前日"));

    if (explorer.value == null || explorer.status === "未获取到") list.push(hinted("tvl_explorer", "浏览器 TVL", "missing"));
    else list.push(levelMetric(d, "tvl_explorer", "浏览器 TVL", finiteOrNull(explorer.value), null, null));

    list.push(levelMetric(d, "tvl_dashboard", "官方 dashboard TVL", finiteOrNull(dash.value_usd), null, null));
    list.push(levelMetric(d, "tvl_phalanx", "Phalanx 印刷 TVL", finiteOrNull(phalanx.value), null, null));

    list.push(levelMetric(d, "bridge_total", "桥流量（汇总）", finiteOrNull(bridge.total24h_usd), finiteOrNull(bridge.change_1d_pct_aggregate), "1日变化"));
    list.push(levelMetric(d, "bridge_protocol", "Anubis Bridge 流量", finiteOrNull(protocol.total24h_usd), finiteOrNull(protocol.change_1d_pct), "1日变化"));
    list.push(changeWindow(d, "bridge_change_7d", "桥流量 7日变化", finiteOrNull(bridge.change_7d_pct)));
    list.push(levelMetric(d, "bridge_7d", "桥流量（7日）", finiteOrNull(bridge.total7d_usd), null, null));
    list.push(levelMetric(d, "bridge_30d", "桥流量（30日）", finiteOrNull(bridge.total30d_usd), null, null));

    list.push(levelMetric(d, "pool_depth", "流动性池深度", finiteOrNull(pool.depth_usd_usdt_peg1), null, null));
    list.push(levelMetric(d, "pool_volume_24h", "主池 24小时成交量", finiteOrNull(pool.geckoterminal_volume_24h_usd), null, null));
    list.push(levelMetric(d, "holders", "持有人", finiteOrNull(whales.holders_count), null, null));
    /* 发布的是质押比例，不是质押数量。没有日变化时不把这个百分数当成涨跌。 */
    list.push(levelMetric(d, "staked_pct", "质押比例（官方 dashboard）", finiteOrNull(dash.staked_pct), null, null));

    if (finiteOrNull(d.node_count) == null && finiteOrNull((d.network || {}).consensus_nodes) == null && !seriesFor(d, "node_count").length) {
      list.push(hinted("node_count", "共识层节点数", "absent"));
    } else {
      list.push(levelMetric(d, "node_count", "共识层节点数", finiteOrNull(d.node_count != null ? d.node_count : (d.network || {}).consensus_nodes), null, null));
    }
    if (finiteOrNull(d.reward_rate) == null && !seriesFor(d, "reward_rate").length) {
      list.push(hinted("reward_rate", "奖励率", "absent"));
    } else {
      list.push(levelMetric(d, "reward_rate", "奖励率", finiteOrNull(d.reward_rate), null, null));
    }

    var kline = aveSeries(d).slice().sort(function (a, b) { return a.ms - b.ms; });
    if (!kline.length) list.push(hinted("ave_kline", "Ave 交易对 K 线", "absent"));
    else {
      var ave = levelMetric(d, "ave_kline", "Ave 交易对 K 线", kline[kline.length - 1].value, null, null);
      ave.series = kline;
      if (ave.value == null) ave.statusHint = "missing";
      list.push(ave);
    }

    if (tier.value == null || tier.status === "未获取到") list.push(hinted("o2_tier", "O2 当前税档", "missing"));
    else list.push(levelMetric(d, "o2_tier", "O2 当前税档", finiteOrNull(tier.value), null, null));

    return list;
  }

  function evaluateMetric(metric, rules) {
    var result = {
      id: metric.id,
      label: metric.label,
      anchor: metric.anchor || metric.id,
      anomalies: [],
      status: "ok",
      dailyPct: null,
      dailySource: null,
      dailyChecked: false,
      streakEvaluated: false,
      detail: ""
    };
    if (metric.statusHint === "absent") {
      result.status = "absent";
      result.detail = "数据中没有这一项";
      return result;
    }
    if (metric.statusHint === "missing" || (metric.kind === "level" && metric.value == null)) {
      result.status = "missing";
      result.detail = "未获取到或为空";
      return result;
    }

    var seriesEval = evaluateSeries(metric.series, rules);
    if (metric.kind === "change_window" && !(metric.series && metric.series.length)) {
      result.status = "not_daily";
      result.detail = "这是更长窗口的涨跌幅，不是日变化，也没有该涨跌幅自己的轮次历史";
      return result;
    }

    var dailyPct = null;
    var fromSeries = false;
    if (seriesEval.dailyPct != null) {
      dailyPct = seriesEval.dailyPct;
      fromSeries = true;
    } else if (metric.dailyPct != null) {
      dailyPct = metric.dailyPct;
    }
    if (dailyPct != null) {
      result.dailyPct = dailyPct;
      result.dailyChecked = true;
      result.dailySource = fromSeries ? "同一时刻序列" : (metric.dailySource || "日变化");
      if (Math.abs(dailyPct) > rules.dailyAbsPct) {
        result.anomalies.push({
          rule: "daily",
          deviationPct: dailyPct,
          detail: "日变化 " + fmtSignedPct(dailyPct) + "（阈值 ±" + rules.dailyAbsPct + "%，取" + result.dailySource + "）"
        });
      }
    }

    if (seriesEval.streakEvaluated) {
      result.streakEvaluated = true;
      if (seriesEval.streakHit) {
        result.anomalies.push({
          rule: "streak",
          deviationPct: seriesEval.devs[seriesEval.devs.length - 1],
          detail: "连续 " + rules.streakRounds + " 轮相对近 " + rules.baselineDays + " 日同时刻基准同向偏离 "
            + seriesEval.devs.map(fmtSignedPct).join("、")
            + "（阈值 ±" + rules.streakAbsPct + "%）"
        });
      }
    }

    if (result.anomalies.length) {
      result.status = "anomaly";
      result.detail = result.anomalies.map(function (item) { return item.detail; }).join("；");
      return result;
    }
    if (!result.dailyChecked && !result.streakEvaluated) {
      result.status = "insufficient";
      result.detail = "没有已发布的日变化，也没有够长的同时刻轮次历史";
      return result;
    }
    var bits = [];
    if (result.dailyChecked) bits.push("日变化 " + fmtSignedPct(result.dailyPct) + "，未超过 ±" + rules.dailyAbsPct + "%");
    if (result.streakEvaluated) bits.push("连续偏离未超过阈值");
    else if (metric.series && metric.series.length) bits.push("连续偏离所需历史不足");
    result.status = "ok";
    result.detail = bits.join("；");
    return result;
  }

  function evaluateSnapshot(data, rules) {
    rules = rules || ANOMALY_RULES;
    return metricsFromSnapshot(data).map(function (metric) { return evaluateMetric(metric, rules); });
  }

  function evaluationNote(rows, rules) {
    rules = rules || ANOMALY_RULES;
    var parts = [];
    var checked = rows.filter(function (row) { return row.dailyChecked; });
    if (checked.length) {
      parts.push("日变化规则已检查：" + checked.map(function (row) {
        var hit = row.anomalies.some(function (item) { return item.rule === "daily"; });
        return row.label + " " + fmtSignedPct(row.dailyPct) + "（" + (row.dailySource || "日变化") + "，" + (hit ? "已标记" : "未超过 ±" + rules.dailyAbsPct + "%") + "）";
      }).join("；") + "。");
    } else {
      parts.push("本轮没有可套用的日变化。");
    }
    if (rows.some(function (row) { return row.streakEvaluated; })) {
      var hits = rows.filter(function (row) { return row.anomalies.some(function (item) { return item.rule === "streak"; }); });
      parts.push(hits.length
        ? "连续偏离规则已标记：" + hits.map(function (row) { return row.label; }).join("、") + "。"
        : "连续偏离规则已在历史够长的指标上算过，没有因此标记的项。");
    } else {
      parts.push("近 " + rules.baselineDays + " 日同一时刻（" + rules.slots.join(" / ") + "）序列和连续 " + rules.streakRounds + " 轮历史都不完整，连续偏离规则不标记，也不编造缺失的轮次。");
    }
    function names(status) {
      return rows.filter(function (row) { return row.status === status; }).map(function (row) { return row.label; });
    }
    var notDaily = names("not_daily");
    var insufficient = names("insufficient");
    var missing = names("missing");
    var absent = names("absent");
    if (notDaily.length) parts.push("有数值，但不是日变化，且没有该数值自己的轮次历史，不按日变化阈值标记：" + notDaily.join("、") + "。");
    if (insufficient.length) parts.push("没有日变化或轮次历史，不标记：" + insufficient.join("、") + "。");
    if (missing.length) parts.push("未获取到或为空，不标记：" + missing.join("、") + "。");
    if (absent.length) parts.push("数据里没有，不编造、不标记：" + absent.join("、") + "。");
    return parts.join("");
  }

  function emptyNode(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function setHasAnomaly(el, on) {
    if (!el) return;
    var parts = String(el.className || "").split(/\s+/).filter(function (name) { return name && name !== "has-anomaly"; });
    if (on) parts.push("has-anomaly");
    el.className = parts.join(" ");
  }

  function anomalyItems(rows) {
    return rows.filter(function (row) { return row.anomalies.length; });
  }

  function applyToPage(data, doc) {
    var root = doc || document;
    var rows = evaluateSnapshot(data);
    var summary = root.getElementById("anomaly-summary");
    var note = root.getElementById("anomaly-rules-note");
    var evalNote = root.getElementById("anomaly-eval");
    var card = root.getElementById("anomaly-summary-card");
    if (note) note.textContent = rulesNote(ANOMALY_RULES);
    if (evalNote) evalNote.textContent = evaluationNote(rows, ANOMALY_RULES);
    var flagged = anomalyItems(rows);
    setHasAnomaly(card, flagged.length > 0);
    if (summary) {
      emptyNode(summary);
      if (!flagged.length) {
        var none = root.createElement("li");
        none.className = "anomaly-none";
        none.textContent = "本轮没有达到阈值的异常项。";
        summary.appendChild(none);
      } else {
        flagged.forEach(function (row) {
          var li = root.createElement("li");
          li.className = "anomaly-item";
          li.textContent = row.label + "：" + row.detail;
          summary.appendChild(li);
        });
      }
    }
    root.querySelectorAll(".anomaly-flag").forEach(function (node) { node.remove(); });
    flagged.forEach(function (row) {
      root.querySelectorAll('[data-anomaly-id="' + row.anchor + '"]').forEach(function (el) {
        var flag = root.createElement("span");
        flag.className = "anomaly-flag";
        flag.title = row.detail;
        flag.setAttribute("aria-label", "异常");
        flag.textContent = "! 异常";
        el.appendChild(flag);
      });
    });
    return rows;
  }

  function showLoadError(doc) {
    var root = doc || document;
    var summary = root.getElementById("anomaly-summary");
    var card = root.getElementById("anomaly-summary-card");
    setHasAnomaly(card, false);
    root.querySelectorAll(".anomaly-flag").forEach(function (node) { node.remove(); });
    if (!summary) return;
    emptyNode(summary);
    var li = root.createElement("li");
    li.className = "anomaly-none";
    li.textContent = "没能读到 data.json，本轮不标记异常。";
    summary.appendChild(li);
  }

  return {
    ANOMALY_RULES: ANOMALY_RULES,
    rulesNote: rulesNote,
    slotOf: slotOf,
    evaluateSeries: evaluateSeries,
    metricsFromSnapshot: metricsFromSnapshot,
    evaluateSnapshot: evaluateSnapshot,
    evaluationNote: evaluationNote,
    applyToPage: applyToPage,
    showLoadError: showLoadError
  };
});
