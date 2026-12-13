import type { Reason } from "../types.js";

const DICT: Record<string, { en: string; ar: string }> = {
  momentum_window: {
    en: "One-hour price change from the market provider is {pct}%.",
    ar: "تغيّر السعر خلال ساعة من مزود السوق هو {pct}٪.",
  },
  momentum_return: {
    en: "Close-to-close return over the last {bars} candles is {pct}%.",
    ar: "العائد من الإغلاق إلى الإغلاق خلال آخر {bars} شمعة هو {pct}٪.",
  },
  volume_ratio: {
    en: "Recent USD volume is {ratio}× the earlier window.",
    ar: "حجم التداول بالدولار مؤخرًا يعادل {ratio}× النافذة السابقة.",
  },
  volume_unknown: {
    en: "Candle volume was missing, so volume is not scored.",
    ar: "حجم الشموع غير موجود، لذلك لا تُحتسب إشارة الحجم.",
  },
  liquidity: {
    en: "Pool liquidity is about ${usd}.",
    ar: "سيولة المجمع حوالي ${usd}.",
  },
  liquidity_unknown: {
    en: "GMGN did not return liquidity. That is treated as unknown, not as deep liquidity.",
    ar: "لم تُرجع GMGN السيولة. يُعامل ذلك كمجهول وليس كسيولة عميقة.",
  },
  volatility: {
    en: "Realized volatility of log returns is {vol}.",
    ar: "التقلب المحقق لعوائد اللوغاريتم هو {vol}.",
  },
  candles_short: {
    en: "Only {n} candles were available.",
    ar: "المتاح {n} شمعة فقط.",
  },
  ma_spread: {
    en: "Fast MA versus slow MA spread is {pct}%.",
    ar: "الفارق بين المتوسط السريع والبطيء هو {pct}٪.",
  },
  rsi_value: {
    en: "RSI(14) is {rsi}.",
    ar: "مؤشر RSI‏(14) عند {rsi}.",
  },
  breakout_up: {
    en: "The last close broke the prior {bars}-candle high.",
    ar: "آخر إغلاق كسر قمة آخر {bars} شمعة.",
  },
  breakout_down: {
    en: "The last close broke the prior {bars}-candle low.",
    ar: "آخر إغلاق كسر قاع آخر {bars} شمعة.",
  },
  trend_flat: {
    en: "Price is inside the recent range.",
    ar: "السعر داخل النطاق الأخير.",
  },
  top10: {
    en: "Top-10 holders control {pct}% of supply.",
    ar: "أكبر 10 محافظ تملك {pct}٪ من المعروض.",
  },
  smart_wallets: {
    en: "GMGN tags {n} smart-money wallets in this token.",
    ar: "تصنّف GMGN‏ {n} محفظة أموال ذكية في هذا الرمز.",
  },
  whale_wallets: {
    en: "GMGN tags {n} whale wallets.",
    ar: "تصنّف GMGN‏ {n} محفظة حوت.",
  },
  dev_hold: {
    en: "Creator status is {status}; creator hold rate is {pct}%.",
    ar: "حالة المنشئ {status}؛ ونسبة احتفاظه {pct}٪.",
  },
  snipers: {
    en: "Sniper hold rate {pct}% across {n} tagged sniper wallets.",
    ar: "نسبة احتفاظ القناصين {pct}٪ عبر {n} محفظة مصنّفة.",
  },
  bundlers: {
    en: "Bundler volume share is {pct}%.",
    ar: "حصة حجم المجمعين (bundlers) هي {pct}٪.",
  },
  rats: {
    en: "Rat-trader volume share is {pct}%.",
    ar: "حصة حجم متداولي الفئران هي {pct}٪.",
  },
  fresh_wallets: {
    en: "Fresh-wallet rate is {pct}%.",
    ar: "نسبة المحافظ الجديدة {pct}٪.",
  },
  insiders: {
    en: "RugCheck reports {n} insider-graph accounts. This is not a sniper count.",
    ar: "RugCheck يرصد {n} حسابًا في شبكة الداخليين. هذا ليس عدد قناصين.",
  },
  onchain_sparse: {
    en: "On-chain tag fields were mostly empty, so this analyst stays near neutral.",
    ar: "حقول التصنيف على السلسلة كانت شبه فارغة، لذلك يبقى هذا المحلل قرب الحياد.",
  },
  honeypot_yes: {
    en: "Honeypot flag is positive (is_honeypot / honeypot=1 / can_not_sell=1). Buy is blocked.",
    ar: "علم المصيدة إيجابي. الشراء محظور.",
  },
  honeypot_no: {
    en: "Honeypot checks do not flag a trap.",
    ar: "فحوصات المصيدة لا تشير إلى فخ.",
  },
  honeypot_unknown: {
    en: "Honeypot status was not measured. Unknown is not treated as safe.",
    ar: "حالة المصيدة غير مقيسة. المجهول لا يُعامل كأمان.",
  },
  mint_open: {
    en: "Mint authority is not renounced.",
    ar: "صلاحية السك ليست متنازلاً عنها.",
  },
  mint_renounced: {
    en: "Mint authority is renounced.",
    ar: "صلاحية السك متنازَل عنها.",
  },
  mint_unknown: {
    en: "Mint authority was not in the payload.",
    ar: "صلاحية السك غير موجودة في البيانات.",
  },
  freeze_open: {
    en: "Freeze authority is not renounced.",
    ar: "صلاحية التجميد ليست متنازلاً عنها.",
  },
  freeze_renounced: {
    en: "Freeze authority is renounced.",
    ar: "صلاحية التجميد متنازَل عنها.",
  },
  freeze_unknown: {
    en: "Freeze authority was not in the payload.",
    ar: "صلاحية التجميد غير موجودة في البيانات.",
  },
  tax: {
    en: "Buy tax {buy}% / sell tax {sell}%.",
    ar: "ضريبة الشراء {buy}٪ / ضريبة البيع {sell}٪.",
  },
  rug: {
    en: "GMGN rug ratio is {pct}%.",
    ar: "نسبة مخاطر السحب (rug) لدى GMGN هي {pct}٪.",
  },
  lp_burned: {
    en: "LP burn status is burn.",
    ar: "حالة حرق السيولة هي burn.",
  },
  lp_locked: {
    en: "LP lock percent is {pct}%.",
    ar: "نسبة قفل السيولة {pct}٪.",
  },
  lp_unlocked: {
    en: "LP is neither burned nor locked.",
    ar: "السيولة ليست محروقة ولا مقفلة.",
  },
  lp_unknown: {
    en: "LP burn/lock fields were missing.",
    ar: "حقول حرق/قفل السيولة غير موجودة.",
  },
  top10_extreme: {
    en: "Top-10 concentration {pct}% is extreme.",
    ar: "تركز أكبر 10 محافظ عند {pct}٪ مرتفع جدًا.",
  },
  token_too_new: {
    en: "Token age is {sec}s, under the hard floor of 60s.",
    ar: "عمر الرمز {sec} ثانية، أقل من حد 60 ثانية.",
  },
  token_young: {
    en: "Token age is {min} minutes, under the configured minimum.",
    ar: "عمر الرمز {min} دقيقة، أقل من الحد المضبوط.",
  },
  token_age_unknown: {
    en: "Token age was missing. A missing age does not pass the check.",
    ar: "عمر الرمز غير معروف. الغياب لا يعني اجتياز الفحص.",
  },
  wash_trading: {
    en: "GMGN flagged wash trading.",
    ar: "أشارت GMGN إلى تداول صوري.",
  },
  security_unavailable: {
    en: "No security report was returned. The buy is refused. Missing data is not treated as safe.",
    ar: "لم يصل تقرير أمان. الشراء مرفوض. غياب البيانات لا يُحسب أمانًا.",
  },
  security_ok: {
    en: "The measured security checks that are present look acceptable. Missing checks still block a buy.",
    ar: "فحوصات الأمان المتوفرة تبدو مقبولة. الفحوصات الغائبة ما زالت تمنع الشراء.",
  },
  social_links: {
    en: "{n} social links are present on the GMGN profile (X / site / Telegram).",
    ar: "يوجد {n} روابط اجتماعية في بطاقة GMGN (إكس / موقع / تيليغرام).",
  },
  social_none: {
    en: "The GMGN profile has no X, website, or Telegram link.",
    ar: "بطاقة GMGN بلا رابط إكس أو موقع أو تيليغرام.",
  },
  social_heat: {
    en: "GMGN visiting count is {n}.",
    ar: "عدد زيارات GMGN هو {n}.",
  },
  social_renames: {
    en: "The linked X account has {n} recorded renames. This is context, not a trade by itself.",
    ar: "حساب إكس المرتبط لديه {n} عمليات تغيير اسم مسجّلة. هذا سياق وليس صفقة بحد ذاته.",
  },
  social_missing: {
    en: "No social object was returned.",
    ar: "لم يُرجَع كائن الروابط الاجتماعية.",
  },
  no_price: {
    en: "No price was returned, so the desk will not trade.",
    ar: "لم يُرجَع سعر، لذلك لن يتداول المكتب.",
  },
  buy_ready: {
    en: "Weighted score {score} and convergence {conv} clear the buy rule. Size {size} USDT.",
    ar: "الدرجة المرجّحة {score} والتقارب {conv} يجتازان قاعدة الشراء. الحجم {size} USDT.",
  },
  sell_ready: {
    en: "Weighted score {score} and convergence {conv} clear the sell rule for an open position.",
    ar: "الدرجة المرجّحة {score} والتقارب {conv} يجتازان قاعدة البيع لمركز مفتوح.",
  },
  sell_no_position: {
    en: "The analysts lean sell, and there is no open position to exit. Spot only — nothing is shorted.",
    ar: "المحللون يميلون للبيع ولا يوجد مركز مفتوح. السوق فوري فقط — لا بيع على المكشوف.",
  },
  hold_below: {
    en: "Score {score} with convergence {conv} does not clear the buy or sell rule.",
    ar: "الدرجة {score} مع تقارب {conv} لا تجتاز قاعدة الشراء أو البيع.",
  },
  blocked_incomplete: {
    en: "A buy was the raw lean, but missing safety fields block it. Unknown is not safe.",
    ar: "الميل الخام شراء، لكن حقول الأمان الناقصة تمنعه. المجهول ليس أمانًا.",
  },
  blocked_veto: {
    en: "Security veto: {reason}",
    ar: "فيتو الأمان: {reason}",
  },
  blocked_risk: {
    en: "Risk manager veto: {reason}",
    ar: "فيتو مدير المخاطر: {reason}",
  },
  kill_switch: {
    en: "Kill switch is on. New entries and signal exits are stopped.",
    ar: "مفتاح الإيقاف مفعّل. تتوقف المداخل الجديدة وخروج الإشارة.",
  },
  risk_positions: {
    en: "Open positions {open} are already at the cap of {max}.",
    ar: "المراكز المفتوحة {open} بلغت السقف {max}.",
  },
  risk_daily: {
    en: "Day P&L {pnl} USDT is through the daily loss limit of {limit} USDT.",
    ar: "ربح/خسارة اليوم {pnl} USDT تجاوز حد الخسارة اليومي {limit} USDT.",
  },
  risk_cooldown: {
    en: "This token is in cooldown for {sec}s.",
    ar: "هذا الرمز في فترة تبريد لمدة {sec} ث.",
  },
  risk_balance: {
    en: "Tradable size {size} USDT is below the 0.01 USDT minimum after the cap and the balance.",
    ar: "الحجم القابل للتداول {size} USDT أقل من الحد الأدنى 0.01 بعد السقف والرصيد.",
  },
  risk_balance_unknown: {
    en: "Live balance is unknown, so a buy is refused instead of assuming funds.",
    ar: "الرصيد الحي غير معروف، لذلك يُرفض الشراء بدل افتراض وجود رصيد.",
  },
  risk_pnl_unknown: {
    en: "Daily P&L is unknown in live mode, so a new buy is refused.",
    ar: "ربح/خسارة اليوم غير معروفة في الوضع الحي، لذلك يُرفض شراء جديد.",
  },
  risk_slippage: {
    en: "Slippage {slip}% is outside the allowed 0.1–50% rail.",
    ar: "الانزلاق {slip}٪ خارج السكة المسموحة 0.1–50٪.",
  },
  size_capped: {
    en: "Requested size was capped at {size} USDT.",
    ar: "تم قص الحجم المطلوب إلى {size} USDT.",
  },
  stop_loss: {
    en: "Stop-loss hit at {pct}% from entry.",
    ar: "وقف الخسارة تحقق عند {pct}٪ من الدخول.",
  },
  take_profit: {
    en: "Take-profit hit at {pct}% from entry.",
    ar: "جني الربح تحقق عند {pct}٪ من الدخول.",
  },
  paper_fill: {
    en: "Paper {side} filled from {source}. Not an on-chain trade.",
    ar: "تنفيذ ورقي ({side}) من {source}. ليست صفقة على السلسلة.",
  },
  plan_blocks_swap: {
    en: "Quote/swap weight is 10 and the {plan} bucket capacity cannot hold it. Research still works. Set GMGN_PLAN=plus or pro after you upgrade.",
    ar: "وزن التسعير/المبادلة 10 وسعة دلو خطة {plan} لا تسعه. البحث ما زال يعمل. اضبط GMGN_PLAN بعد الترقية إلى plus أو pro.",
  },
  live_refused: {
    en: "Live mode needs ALLOW_LIVE_TRADING=true and the dashboard confirmation.",
    ar: "الوضع الحي يحتاج ALLOW_LIVE_TRADING=true وتأكيد لوحة التحكم.",
  },
  llm_skipped: {
    en: "LLM note skipped ({reason}). The decision above is deterministic.",
    ar: "تم تخطي ملاحظة النموذج ({reason}). القرار أعلاه حتمي.",
  },
};

export function text(code: string, params: Record<string, string | number> = {}): Reason {
  const row = DICT[code] ?? { en: code, ar: code };
  const fill = (template: string) => template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ""));
  return { code, params, en: fill(row.en), ar: fill(row.ar) };
}

export function joinReasons(reasons: Reason[], lang: "en" | "ar"): string {
  return reasons.map((reason) => (lang === "ar" ? reason.ar : reason.en)).join(" ");
}
