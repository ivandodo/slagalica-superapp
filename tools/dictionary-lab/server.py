"""HTTP JSON API and static asset server for Slagalica Dictionary Lab."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sqlite3
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from indexer import (
    BASE_DIR,
    DB_PATH,
    MAX_EXPORT_LEN,
    MAX_INDEX_LEN,
    MIN_EXPORT_LEN,
    MIN_INDEX_LEN,
    OVERRIDES_PATH,
    SEED_LENGTHS,
    SEED_MIN_FREQ,
    ensure_index,
    get_override_sets,
    get_stem_blacklisted_words,
    load_overrides,
    rebuild_dictionary_json,
    save_overrides,
)
from rules import (
    cyr_to_lat,
    evaluate_srlex_row,
    is_cyrillic_word,
    lat_to_ascii,
    normalize_to_cyr_upper,
    query_to_cyr_patterns,
)

STATIC_DIR = os.path.join(BASE_DIR, "static")

VALID_OVERRIDE_LISTS = {
    "whitelistWords",
    "blacklistWords",
    "blacklistPrefixes",
    "blacklistLemmas",
    "seedBlacklistWords",
}

_OVERRIDES_LOCK = threading.Lock()
_REBUILD_LOCK = threading.Lock()
_THREAD_LOCAL = threading.local()


def _sqlite_regexp(pattern: str | None, value: str | None) -> int:
    if pattern is None or value is None:
        return 0
    try:
        return 1 if re.search(pattern, value, re.IGNORECASE) else 0
    except re.error:
        return 0


def _get_conn() -> sqlite3.Connection:
    conn: sqlite3.Connection | None = getattr(_THREAD_LOCAL, "conn", None)
    if conn is None:
        conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.create_function("REGEXP", 2, _sqlite_regexp)
        _THREAD_LOCAL.conn = conn
    return conn


def _contains_cyrillic(text: str) -> bool:
    return any("\u0400" <= ch <= "\u04ff" for ch in text)


def _compute_override_state(
    word: str,
    base_accepted: bool,
    lemma_cyr: str,
    ov_sets: dict[str, Any],
    stem_bl_words: set[str],
) -> tuple[bool, str]:
    if word in ov_sets["whitelist"]:
        return True, "whitelisted"
    if word in ov_sets["blacklist"]:
        return False, "blacklisted_word"
    if ov_sets["blacklist_prefixes"] and word.startswith(ov_sets["blacklist_prefixes"]):
        return False, "blacklisted_prefix"
    if (lemma_cyr and lemma_cyr in ov_sets["blacklist_lemmas"]) or (word in stem_bl_words):
        return False, "blacklisted_lemma"
    return base_accepted, "none"


def _build_override_sql_clauses(
    ov_sets: dict[str, Any],
    stem_bl_words: set[str],
) -> tuple[str, list[Any], str, list[Any]]:
    """Return (is_wl_sql, wl_params, is_bl_sql, bl_params)."""
    wl = sorted(ov_sets["whitelist"])
    if wl:
        ph = ",".join("?" for _ in wl)
        is_wl_sql = f"word IN ({ph})"
        wl_params: list[Any] = list(wl)
    else:
        is_wl_sql = "0"
        wl_params = []

    bl_parts: list[str] = []
    bl_params: list[Any] = []

    bl = sorted(ov_sets["blacklist"])
    if bl:
        ph = ",".join("?" for _ in bl)
        bl_parts.append(f"word IN ({ph})")
        bl_params.extend(bl)

    for pref in ov_sets["blacklist_prefixes"]:
        bl_parts.append("SUBSTR(word, 1, ?) = ?")
        bl_params.extend([len(pref), pref])

    bl_lemmas = sorted(ov_sets["blacklist_lemmas"])
    if bl_lemmas:
        ph = ",".join("?" for _ in bl_lemmas)
        bl_parts.append(f"lemma_cyr IN ({ph})")
        bl_params.extend(bl_lemmas)

    if stem_bl_words:
        stems = sorted(stem_bl_words)
        ph = ",".join("?" for _ in stems)
        bl_parts.append(f"word IN ({ph})")
        bl_params.extend(stems)

    if bl_parts:
        is_bl_sql = "(" + " OR ".join(bl_parts) + ")"
    else:
        is_bl_sql = "0"

    return is_wl_sql, wl_params, is_bl_sql, bl_params


def handle_stats() -> dict[str, Any]:
    conn = _get_conn()
    with _OVERRIDES_LOCK:
        overrides = load_overrides(OVERRIDES_PATH)
    ov_sets = get_override_sets(overrides)
    stem_bl_words = get_stem_blacklisted_words(conn, ov_sets["blacklist_lemmas"])

    total_indexed = conn.execute("SELECT COUNT(*) FROM words").fetchone()[0]
    base_accepted_count = conn.execute("SELECT COUNT(*) FROM words WHERE base_accepted = 1").fetchone()[0]

    # Count base_accepted=1 rows that are turned OFF by blacklist overrides (and not in whitelist)
    _, _, is_bl_sql, bl_params = _build_override_sql_clauses(ov_sets, stem_bl_words)
    is_wl_sql, wl_params, _, _ = _build_override_sql_clauses(ov_sets, stem_bl_words)

    if is_bl_sql != "0":
        removed_by_bl = conn.execute(
            f"SELECT COUNT(*) FROM words WHERE base_accepted = 1 AND {is_bl_sql} AND NOT ({is_wl_sql})",
            bl_params + wl_params,
        ).fetchone()[0]
    else:
        removed_by_bl = 0

    # Count whitelistWords that have base_accepted=0 or are outside the DB
    added_in_db_wl = 0
    added_outside_db_wl = 0
    if ov_sets["whitelist"]:
        wl_list = sorted(ov_sets["whitelist"])
        ph = ",".join("?" for _ in wl_list)
        db_wl_rows = conn.execute(
            f"SELECT word, base_accepted FROM words WHERE word IN ({ph})",
            tuple(wl_list),
        ).fetchall()
        in_db_wl = {r["word"]: r["base_accepted"] for r in db_wl_rows}
        for w in wl_list:
            if w not in in_db_wl:
                if is_cyrillic_word(w) and MIN_INDEX_LEN <= len(w) <= MAX_INDEX_LEN:
                    added_outside_db_wl += 1
            elif in_db_wl[w] == 0:
                added_in_db_wl += 1

    accepted_in_db = base_accepted_count - removed_by_bl + added_in_db_wl
    accepted_count = accepted_in_db + added_outside_db_wl
    rejected_count = max(0, total_indexed - accepted_in_db)

    # Compute exact live seed counts across lengths 10, 11, 12
    seed_counts = {str(L): 0 for L in SEED_LENGTHS}
    seed_bl = ov_sets["seed_blacklist"]
    for r in conn.execute(
        "SELECT word, length, lemma_cyr FROM words WHERE length IN (10, 11, 12) AND base_accepted = 1 AND freq >= ?",
        (SEED_MIN_FREQ,),
    ):
        w = r["word"]
        acc, _ = _compute_override_state(w, True, r["lemma_cyr"], ov_sets, stem_bl_words)
        if acc and w not in seed_bl:
            seed_counts[str(r["length"])] += 1

    if ov_sets["whitelist"]:
        wl_list = [w for w in ov_sets["whitelist"] if len(w) in SEED_LENGTHS and w not in seed_bl]
        if wl_list:
            ph = ",".join("?" for _ in wl_list)
            for r in conn.execute(
                f"SELECT word, length FROM words WHERE word IN ({ph}) AND base_accepted = 0 AND freq >= ?",
                tuple(wl_list) + (SEED_MIN_FREQ,),
            ):
                seed_counts[str(r["length"])] += 1

    return {
        "totalIndexed": total_indexed,
        "acceptedCount": accepted_count,
        "rejectedCount": rejected_count,
        "seedCounts": seed_counts,
        "overridesCount": {
            "whitelistWords": len(overrides["whitelistWords"]),
            "blacklistWords": len(overrides["blacklistWords"]),
            "blacklistPrefixes": len(overrides["blacklistPrefixes"]),
            "blacklistLemmas": len(overrides["blacklistLemmas"]),
            "seedBlacklistWords": len(overrides["seedBlacklistWords"]),
        },
    }


def handle_search(params: dict[str, list[str]]) -> tuple[int, dict[str, Any]]:
    q = (params.get("q", [""])[0] or "").strip()
    use_regex = (params.get("regex", ["0"])[0] or "0") in ("1", "true", "True")
    status = params.get("status", ["all"])[0] or "all"
    pos = params.get("pos", ["all"])[0] or "all"
    reason = params.get("reason", ["all"])[0] or "all"
    sort = params.get("sort", ["freq"])[0] or "freq"

    try:
        min_len = max(MIN_INDEX_LEN, min(MAX_INDEX_LEN, int(params.get("min_len", [str(MIN_INDEX_LEN)])[0])))
    except ValueError:
        min_len = MIN_INDEX_LEN
    try:
        max_len = max(MIN_INDEX_LEN, min(MAX_INDEX_LEN, int(params.get("max_len", ["14"])[0])))
    except ValueError:
        max_len = 14
    if min_len > max_len:
        min_len, max_len = max_len, min_len

    try:
        limit = max(1, min(500, int(params.get("limit", ["80"])[0])))
    except ValueError:
        limit = 80
    try:
        offset = max(0, int(params.get("offset", ["0"])[0]))
    except ValueError:
        offset = 0

    if use_regex and q:
        try:
            re.compile(q, re.IGNORECASE)
        except re.error as err:
            return HTTPStatus.BAD_REQUEST, {"error": f"Неисправан регуларни израз: {err}"}

    conn = _get_conn()
    with _OVERRIDES_LOCK:
        overrides = load_overrides(OVERRIDES_PATH)
    ov_sets = get_override_sets(overrides)
    stem_bl_words = get_stem_blacklisted_words(conn, ov_sets["blacklist_lemmas"])

    is_wl_sql, wl_params, is_bl_sql, bl_params = _build_override_sql_clauses(ov_sets, stem_bl_words)
    eff_accepted_sql = f"({is_wl_sql} OR (base_accepted = 1 AND NOT {is_bl_sql}))"
    eff_accepted_params = wl_params + bl_params

    len_col = "+length" if q else "length"
    where_clauses: list[str] = [f"{len_col} BETWEEN ? AND ?"]
    where_params: list[Any] = [min_len, max_len]

    if pos != "all":
        where_clauses.append("pos = ?")
        where_params.append(pos)

    if reason != "all":
        where_clauses.append("reason_code = ?")
        where_params.append(reason)

    if status == "accepted":
        where_clauses.append(eff_accepted_sql)
        where_params.extend(eff_accepted_params)
    elif status == "rejected":
        where_clauses.append(f"NOT ({eff_accepted_sql})")
        where_params.extend(eff_accepted_params)
    elif status == "overridden":
        seed_bl = sorted(ov_sets["seed_blacklist"])
        if seed_bl:
            ph = ",".join("?" for _ in seed_bl)
            seed_sql = f"word IN ({ph})"
            seed_p: list[Any] = list(seed_bl)
        else:
            seed_sql = "0"
            seed_p = []
        where_clauses.append(f"({is_wl_sql} OR {is_bl_sql} OR {seed_sql})")
        where_params.extend(wl_params + bl_params + seed_p)
    elif status == "seeds":
        seed_bl = sorted(ov_sets["seed_blacklist"])
        where_clauses.append(f"({eff_accepted_sql}) AND length IN (10, 11, 12) AND freq >= ?")
        where_params.extend(eff_accepted_params)
        where_params.append(SEED_MIN_FREQ)
        if seed_bl:
            ph = ",".join("?" for _ in seed_bl)
            where_clauses.append(f"word NOT IN ({ph})")
            where_params.extend(seed_bl)

    exact_rank_sql = ""
    exact_rank_params: list[Any] = []

    if q:
        if use_regex:
            if _contains_cyrillic(q):
                where_clauses.append("word REGEXP ?")
                where_params.append(q)
            else:
                where_clauses.append("(word REGEXP ? OR lat_word REGEXP ? OR lat_ascii REGEXP ?)")
                where_params.extend([q, q, q])
        else:
            if _contains_cyrillic(q):
                q_up = q.upper()
                where_clauses.append("INSTR(word, ?) > 0")
                where_params.append(q_up)
                exact_rank_sql = "(CASE WHEN word = ? THEN 0 WHEN SUBSTR(word, 1, ?) = ? THEN 1 ELSE 2 END), "
                exact_rank_params = [q_up, len(q_up), q_up]
            else:
                q_low = q.lower()
                q_ascii = lat_to_ascii(q_low)
                cyr_variants = query_to_cyr_patterns(q)
                sub_clauses = ["INSTR(lat_word, ?) > 0", "INSTR(lat_ascii, ?) > 0"]
                sub_params: list[Any] = [q_low, q_ascii]
                if cyr_variants:
                    ph = ",".join("?" for _ in cyr_variants)
                    sub_clauses.append(f"word IN ({ph})")
                    sub_params.extend(cyr_variants)
                where_clauses.append("(" + " OR ".join(sub_clauses) + ")")
                where_params.extend(sub_params)
                exact_rank_sql = (
                    "(CASE WHEN lat_word = ? OR lat_ascii = ? THEN 0 "
                    "WHEN SUBSTR(lat_word, 1, ?) = ? OR SUBSTR(lat_ascii, 1, ?) = ? THEN 1 ELSE 2 END), "
                )
                exact_rank_params = [q_low, q_ascii, len(q_low), q_low, len(q_ascii), q_ascii]

    where_sql = " AND ".join(where_clauses)

    if sort == "alpha":
        order_sql = f"{exact_rank_sql}word ASC"
    elif sort == "len_desc":
        order_sql = f"{exact_rank_sql}length DESC, freq DESC, word ASC"
    elif sort == "len_asc":
        order_sql = f"{exact_rank_sql}length ASC, freq DESC, word ASC"
    else:
        order_sql = f"{exact_rank_sql}freq DESC, length ASC, word ASC"

    if q:
        rows = conn.execute(
            f"""
            SELECT word, lat_word, length, base_accepted, reason_code, reason_label,
                   pos, lemma_cyr, freq, COUNT(*) OVER() AS _total
            FROM words
            WHERE {where_sql}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
            """,
            where_params + exact_rank_params + [limit, offset],
        ).fetchall()
        if rows:
            total = rows[0]["_total"]
        elif offset > 0:
            total = conn.execute(f"SELECT COUNT(*) FROM words WHERE {where_sql}", where_params).fetchone()[0]
        else:
            total = 0
    else:
        total = conn.execute(f"SELECT COUNT(*) FROM words WHERE {where_sql}", where_params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT word, lat_word, length, base_accepted, reason_code, reason_label,
                   pos, lemma_cyr, freq
            FROM words
            WHERE {where_sql}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
            """,
            where_params + exact_rank_params + [limit, offset],
        ).fetchall()

    seed_bl = ov_sets["seed_blacklist"]
    items: list[dict[str, Any]] = []
    for r in rows:
        w = r["word"]
        eff_acc, ov_state = _compute_override_state(
            w, bool(r["base_accepted"]), r["lemma_cyr"], ov_sets, stem_bl_words
        )
        seed_excl = w in seed_bl
        is_seed = eff_acc and (r["length"] in SEED_LENGTHS) and (r["freq"] >= SEED_MIN_FREQ) and (not seed_excl)
        items.append(
            {
                "word": w,
                "latWord": r["lat_word"],
                "length": r["length"],
                "accepted": eff_acc,
                "overrideState": ov_state,
                "seedExcluded": seed_excl,
                "isSeed": is_seed,
                "pos": r["pos"],
                "lemma": r["lemma_cyr"],
                "freq": r["freq"],
                "reasonCode": r["reason_code"],
                "reasonLabel": r["reason_label"],
            }
        )

    return HTTPStatus.OK, {"total": total, "items": items}


def handle_inspect(params: dict[str, list[str]]) -> tuple[int, dict[str, Any]]:
    raw = (params.get("word", [""])[0] or "").strip()
    if not raw:
        return HTTPStatus.BAD_REQUEST, {"error": "Недостаје параметар 'word'."}

    conn = _get_conn()
    with _OVERRIDES_LOCK:
        overrides = load_overrides(OVERRIDES_PATH)
    ov_sets = get_override_sets(overrides)
    stem_bl_words = get_stem_blacklisted_words(conn, ov_sets["blacklist_lemmas"])

    row: sqlite3.Row | None = None
    if _contains_cyrillic(raw):
        target_word = raw.upper()
        row = conn.execute("SELECT * FROM words WHERE word = ?", (target_word,)).fetchone()
    else:
        q_low = raw.lower()
        q_ascii = lat_to_ascii(q_low)
        cyr_variants = query_to_cyr_patterns(raw)
        if cyr_variants:
            ph = ",".join("?" for _ in cyr_variants)
            row = conn.execute(
                f"""
                SELECT * FROM words
                WHERE word IN ({ph}) OR lat_word = ? OR lat_ascii = ?
                ORDER BY
                    CASE WHEN lat_word = ? THEN 0 WHEN lat_ascii = ? THEN 1 ELSE 2 END,
                    base_accepted DESC,
                    freq DESC
                LIMIT 1
                """,
                tuple(cyr_variants) + (q_low, q_ascii, q_low, q_ascii),
            ).fetchone()
        else:
            row = conn.execute(
                """
                SELECT * FROM words
                WHERE lat_word = ? OR lat_ascii = ?
                ORDER BY base_accepted DESC, freq DESC
                LIMIT 1
                """,
                (q_low, q_ascii),
            ).fetchone()
        target_word = row["word"] if row is not None else (cyr_variants[0] if cyr_variants else normalize_to_cyr_upper(raw))

    seed_bl = ov_sets["seed_blacklist"]
    seed_excl = target_word in seed_bl

    if row is None:
        eff_acc, ov_state = _compute_override_state(target_word, False, "", ov_sets, stem_bl_words)
        valid_cyr = is_cyrillic_word(target_word)
        valid_len = MIN_EXPORT_LEN <= len(target_word) <= MAX_EXPORT_LEN
        pipeline = [
            {
                "step": "1. Дужина и ћирилично писмо",
                "status": "pass" if (valid_cyr and valid_len) else ("warn" if valid_cyr else "fail"),
                "detail": (
                    f"Исправна српска ћирилица ({len(target_word)} слова)."
                    if valid_cyr and valid_len
                    else f"Дужина {len(target_word)} или садржи нећириличне знакове (игра користи {MIN_EXPORT_LEN}–{MAX_EXPORT_LEN} ћириличних слова)."
                ),
            },
            {
                "step": "2. Hunspell речник (sr.dic + sr.aff)",
                "status": "fail",
                "detail": "Реч не постоји у експанзији sr.dic + sr.aff (или је ван опсега 2–15 слова).",
            },
            {
                "step": "3. Ручне измене (overrides.json)",
                "status": "pass" if ov_state == "whitelisted" else "info",
                "detail": (
                    "Одобрено ручно преко whitelistWords."
                    if ov_state == "whitelisted"
                    else "Није у overrides.json — можете је ручно одобрити (Whitelist)."
                ),
            },
        ]
        verdict = (
            "Прихваћено ручно (Whitelist) — реч није у базном индексу."
            if eff_acc
            else "Одбијено: реч није пронађена у базном речнику (sr.dic + sr.aff)."
        )
        return HTTPStatus.OK, {
            "found": False,
            "word": target_word,
            "latWord": cyr_to_lat(target_word),
            "length": len(target_word),
            "accepted": eff_acc,
            "isSeed": False,
            "seedExcluded": seed_excl,
            "overrideState": ov_state,
            "primaryLemma": "",
            "primaryPos": "",
            "freq": 0,
            "verdictSummary": verdict,
            "pipeline": pipeline,
            "srdicSources": [],
            "srlexRows": [],
            "siblings": [],
        }

    w = row["word"]
    lat_w = row["lat_word"]
    length = row["length"]
    base_acc = bool(row["base_accepted"])
    reason_code = row["reason_code"]
    reason_label = row["reason_label"]
    lemma_cyr = row["lemma_cyr"]
    lemma_lat = row["lemma_lat"]
    pos = row["pos"]
    freq = row["freq"]
    ekavian_pair = row["ekavian_pair"]

    eff_acc, ov_state = _compute_override_state(w, base_acc, lemma_cyr, ov_sets, stem_bl_words)
    is_seed = eff_acc and (length in SEED_LENGTHS) and (freq >= SEED_MIN_FREQ) and (not seed_excl)

    srdic_rows = conn.execute(
        "SELECT stem, flags, is_headword, via_pfx19 FROM srdic_sources WHERE word = ? ORDER BY is_headword DESC, via_pfx19 ASC, stem ASC",
        (w,),
    ).fetchall()
    srdic_sources = [
        {
            "stem": r["stem"],
            "flags": r["flags"],
            "isHeadword": bool(r["is_headword"]),
            "viaPfx19": bool(r["via_pfx19"]),
        }
        for r in srdic_rows
    ]

    srlex_db_rows = conn.execute(
        "SELECT wordform, lemma, upos, msd, feats, freq, pmw FROM srlex_rows WHERE lat_word = ? ORDER BY freq DESC",
        (lat_w,),
    ).fetchall()
    srlex_rows: list[dict[str, Any]] = []
    allowed_readings = 0
    for r in srlex_db_rows:
        allowed, note = evaluate_srlex_row(r["wordform"], r["lemma"], r["msd"], r["upos"], r["feats"])
        if allowed:
            allowed_readings += 1
        srlex_rows.append(
            {
                "wordform": r["wordform"],
                "lemma": r["lemma"],
                "upos": r["upos"],
                "msd": r["msd"],
                "feats": r["feats"],
                "freq": r["freq"],
                "pmw": r["pmw"],
                "allowed": allowed,
                "ruleNote": note,
            }
        )

    # Build diagnostic pipeline steps
    in_game_range = MIN_EXPORT_LEN <= length <= MAX_EXPORT_LEN
    pipeline: list[dict[str, str]] = [
        {
            "step": "1. Дужина и ћирилично писмо",
            "status": "pass" if in_game_range else "warn",
            "detail": (
                f"Ћирилица, {length} слова (у опсегу табле {MIN_EXPORT_LEN}–{MAX_EXPORT_LEN})."
                if in_game_range
                else f"Ћирилица, {length} слова (индексирано за увид, али ван опсега игре {MIN_EXPORT_LEN}–{MAX_EXPORT_LEN})."
            ),
        },
        {
            "step": "2. Hunspell речник (sr.dic + sr.aff)",
            "status": "pass",
            "detail": f"Присутно у sr.dic/sr.aff (број изворних основа: {len(srdic_sources)}).",
        },
    ]

    if srlex_rows:
        if allowed_readings > 0:
            pipeline.append(
                {
                    "step": "3. srLex морфолошка провера",
                    "status": "pass",
                    "detail": f"Потврђено у srLex ({allowed_readings} дозвољених од укупно {len(srlex_rows)} читања).",
                }
            )
        else:
            pipeline.append(
                {
                    "step": "3. srLex морфолошка провера",
                    "status": "fail",
                    "detail": f"Постоји {len(srlex_rows)} читања у srLex, али ниједно не испуњава правило (само коси падежи, лични глаголи или PROPN).",
                }
            )
    elif reason_code == "pfx19":
        pipeline.append(
            {
                "step": "3. srLex морфолошка провера",
                "status": "info",
                "detail": f"Облик није директно у srLex, али пролази преко PFX 19 основе ({w[2:]}).",
            }
        )
    else:
        pipeline.append(
            {
                "step": "3. srLex морфолошка провера",
                "status": "fail",
                "detail": "Облик није забележен у srLex корпусу.",
            }
        )

    if reason_code == "ijekavian":
        pipeline.append(
            {
                "step": "4. Строга екавица и Правопис",
                "status": "fail",
                "detail": reason_label,
            }
        )
    elif reason_code == "pravopis":
        pipeline.append(
            {
                "step": "4. Строга екавица и Правопис",
                "status": "fail",
                "detail": reason_label,
            }
        )
    elif base_acc or allowed_readings > 0:
        pipeline.append(
            {
                "step": "4. Строга екавица и Правопис",
                "status": "pass",
                "detail": "Пролази проверу екавице и Правописа.",
            }
        )
    else:
        pipeline.append(
            {
                "step": "4. Строга екавица и Правопис",
                "status": "info",
                "detail": "Није примењено (реч већ одбијена у претходном кораку).",
            }
        )

    if reason_code == "pfx19":
        pipeline.append(
            {
                "step": "5. PFX 19 (не- префиксација)",
                "status": "pass",
                "detail": f"Прихваћено преко не- + основа {w[2:]} (NOUN/ADJ/ADV).",
            }
        )
    elif row["via_pfx19"]:
        pipeline.append(
            {
                "step": "5. PFX 19 (не- префиксација)",
                "status": "info",
                "detail": f"Облик носи ознаку PFX 19 ({w[2:]}); одлука зависи од прихватања основе или директног srLex читања.",
            }
        )

    ov_messages = {
        "whitelisted": ("pass", "Ручно одобрено у overrides.json (whitelistWords)."),
        "blacklisted_word": ("fail", "Ручно одбијено у overrides.json (blacklistWords)."),
        "blacklisted_prefix": ("fail", "Одбијено префиксом из overrides.json (blacklistPrefixes)."),
        "blacklisted_lemma": ("fail", "Одбијено преко леме/основе из overrides.json (blacklistLemmas)."),
        "none": ("info", "Без ручних измена у overrides.json (важи базна одлука)."),
    }
    ov_status, ov_detail = ov_messages[ov_state]
    pipeline.append({"step": "6. Ручне измене (overrides.json)", "status": ov_status, "detail": ov_detail})

    if ov_state == "whitelisted":
        verdict = "Прихваћено ручно (Whitelist)."
    elif ov_state != "none":
        verdict = ov_detail
    else:
        verdict = reason_label

    # Find up to 60 sibling forms sharing stem or lemma_lat
    stems = sorted({s["stem"] for s in srdic_sources})
    sib_words: set[str] = set()
    if stems:
        ph = ",".join("?" for _ in stems)
        for sr in conn.execute(
            f"SELECT DISTINCT word FROM srdic_sources WHERE stem IN ({ph}) AND word != ? LIMIT 150",
            tuple(stems) + (w,),
        ):
            sib_words.add(sr["word"])
    if lemma_lat:
        for lr in conn.execute(
            "SELECT word FROM words WHERE lemma_lat = ? AND word != ? LIMIT 150",
            (lemma_lat, w),
        ):
            sib_words.add(lr["word"])

    siblings: list[dict[str, Any]] = []
    if sib_words:
        sib_list = sorted(sib_words)
        ph = ",".join("?" for _ in sib_list)
        sib_rows = conn.execute(
            f"""
            SELECT word, base_accepted, pos, lemma_cyr, freq, reason_label
            FROM words
            WHERE word IN ({ph})
            ORDER BY base_accepted DESC, freq DESC, word ASC
            LIMIT 60
            """,
            tuple(sib_list),
        ).fetchall()
        for sr in sib_rows:
            s_acc, _ = _compute_override_state(
                sr["word"], bool(sr["base_accepted"]), sr["lemma_cyr"], ov_sets, stem_bl_words
            )
            siblings.append(
                {
                    "word": sr["word"],
                    "accepted": s_acc,
                    "pos": sr["pos"],
                    "freq": sr["freq"],
                    "reasonLabel": sr["reason_label"],
                }
            )
        siblings.sort(key=lambda item: (0 if item["accepted"] else 1, -item["freq"], item["word"]))

    return HTTPStatus.OK, {
        "found": True,
        "word": w,
        "latWord": lat_w,
        "length": length,
        "accepted": eff_acc,
        "isSeed": is_seed,
        "seedExcluded": seed_excl,
        "overrideState": ov_state,
        "primaryLemma": lemma_cyr,
        "primaryPos": pos,
        "freq": freq,
        "ekavianPair": ekavian_pair,
        "verdictSummary": verdict,
        "pipeline": pipeline,
        "srdicSources": srdic_sources,
        "srlexRows": srlex_rows,
        "siblings": siblings,
    }


def handle_post_overrides(body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    action = body.get("action")
    list_name = body.get("list")
    raw_value = (body.get("value") or "").strip()
    note = body.get("note")

    val = normalize_to_cyr_upper(raw_value)
    if not val:
        return HTTPStatus.BAD_REQUEST, {"error": "Вредност не сме бити празна."}

    with _OVERRIDES_LOCK:
        overrides = load_overrides(OVERRIDES_PATH)

        if action == "clear_word":
            for key in ("whitelistWords", "blacklistWords", "seedBlacklistWords"):
                overrides[key] = [x for x in overrides[key] if normalize_to_cyr_upper(x) != val]
            overrides["notes"].pop(val, None)
        elif action in ("add", "remove"):
            if list_name not in VALID_OVERRIDE_LISTS:
                return HTTPStatus.BAD_REQUEST, {"error": f"Непозната листа: {list_name}"}
            cur_list = [normalize_to_cyr_upper(x) for x in overrides[list_name] if x]
            if action == "add":
                if val not in cur_list:
                    cur_list.append(val)
                overrides[list_name] = cur_list
                if list_name == "whitelistWords":
                    overrides["blacklistWords"] = [
                        x for x in overrides["blacklistWords"] if normalize_to_cyr_upper(x) != val
                    ]
                elif list_name == "blacklistWords":
                    overrides["whitelistWords"] = [
                        x for x in overrides["whitelistWords"] if normalize_to_cyr_upper(x) != val
                    ]
                if isinstance(note, str) and note.strip():
                    overrides["notes"][val] = note.strip()
            else:
                overrides[list_name] = [x for x in cur_list if x != val]
                still_present = any(
                    val in {normalize_to_cyr_upper(x) for x in overrides[k]}
                    for k in VALID_OVERRIDE_LISTS
                )
                if not still_present:
                    overrides["notes"].pop(val, None)
        else:
            return HTTPStatus.BAD_REQUEST, {"error": f"Непозната акција: {action}"}

        save_overrides(overrides, OVERRIDES_PATH)
        return HTTPStatus.OK, {"ok": True, "overrides": overrides}


class DictionaryLabHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _serve_static(self, req_path: str) -> None:
        rel = "index.html" if req_path in ("", "/") else req_path.lstrip("/")
        safe_path = os.path.normpath(os.path.join(STATIC_DIR, rel))
        static_root = os.path.abspath(STATIC_DIR)
        if not safe_path.startswith(static_root) or not os.path.isfile(safe_path):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Фајл није пронађен."})
            return

        ctype, _ = mimetypes.guess_type(safe_path)
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"

        with open(safe_path, "rb") as f:
            data = f.read()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        params = parse_qs(parsed.query, keep_blank_values=True)

        try:
            if path == "/api/stats":
                self._send_json(HTTPStatus.OK, handle_stats())
            elif path == "/api/search":
                status, payload = handle_search(params)
                self._send_json(status, payload)
            elif path == "/api/inspect":
                status, payload = handle_inspect(params)
                self._send_json(status, payload)
            elif path == "/api/overrides":
                with _OVERRIDES_LOCK:
                    overrides = load_overrides(OVERRIDES_PATH)
                self._send_json(HTTPStatus.OK, overrides)
            elif path.startswith("/api/"):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Непозната API рута."})
            else:
                self._serve_static(path)
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Грешка на серверу: {err}"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Неисправан Content-Length."})
            return

        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8")) if raw_body else {}
        except json.JSONDecodeError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Неисправан JSON захтев."})
            return

        try:
            if path == "/api/overrides":
                status, payload = handle_post_overrides(body)
                self._send_json(status, payload)
            elif path == "/api/rebuild":
                with _REBUILD_LOCK, _OVERRIDES_LOCK:
                    res = rebuild_dictionary_json(DB_PATH, OVERRIDES_PATH)
                self._send_json(HTTPStatus.OK, res)
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Непозната API рута."})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Грешка на серверу: {err}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Slagalica Dictionary Lab HTTP server")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8765")), help="Port (default: 8765)")
    args = parser.parse_args()

    print("Checking SQLite lexicon index...", flush=True)
    ensure_index(DB_PATH)
    print(f"Dictionary Lab listening on http://{args.host}:{args.port}", flush=True)

    server = ThreadingHTTPServer((args.host, args.port), DictionaryLabHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
