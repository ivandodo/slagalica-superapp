"""SQLite lexicon indexer and public/dictionary.json builder for dictionary-lab."""

from __future__ import annotations

import argparse
import gzip
import json
import os
import sqlite3
import time
from typing import Any

from rules import (
    CYR_ALPHABET,
    REL_PROPN_FLAGS,
    cyr_to_lat,
    cyr_to_lat_ascii,
    filter_pravopis_and_ekavian_detailed,
    format_ijekavian_reason,
    is_allowed_srlex,
    is_cyrillic_word,
    lat_to_cyr_basic,
    normalize_to_cyr_upper,
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
AFF_PATH = os.path.join(DATA_DIR, "sr.aff")
DIC_PATH = os.path.join(DATA_DIR, "sr.dic")
SRLEX_PATH = os.path.join(DATA_DIR, "srLex_v1.3.gz")
DB_PATH = os.path.join(DATA_DIR, "lexicon.sqlite")
OVERRIDES_PATH = os.path.join(BASE_DIR, "overrides.json")
PUBLIC_DICT_PATH = os.path.normpath(os.path.join(BASE_DIR, "..", "..", "public", "dictionary.json"))

MIN_INDEX_LEN = 2
MAX_INDEX_LEN = 15
MIN_EXPORT_LEN = 2
MAX_EXPORT_LEN = 12
SEED_LENGTHS = (10, 11, 12)
SEED_MIN_FREQ = 250

DEFAULT_OVERRIDES: dict[str, Any] = {
    "whitelistWords": [],
    "blacklistWords": [],
    "blacklistPrefixes": [],
    "blacklistLemmas": [],
    "seedBlacklistWords": [],
    "notes": {},
}


def load_overrides(path: str = OVERRIDES_PATH) -> dict[str, Any]:
    """Load overrides.json safely, returning normalized structure."""
    if not os.path.exists(path):
        return {k: (dict(v) if isinstance(v, dict) else list(v)) for k, v in DEFAULT_OVERRIDES.items()}
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return {
        "whitelistWords": list(data.get("whitelistWords", [])),
        "blacklistWords": list(data.get("blacklistWords", [])),
        "blacklistPrefixes": list(data.get("blacklistPrefixes", [])),
        "blacklistLemmas": list(data.get("blacklistLemmas", [])),
        "seedBlacklistWords": list(data.get("seedBlacklistWords", [])),
        "notes": dict(data.get("notes", {})),
    }


def save_overrides(data: dict[str, Any], path: str = OVERRIDES_PATH) -> None:
    """Persist overrides.json atomically."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp_path, path)


def get_override_sets(overrides: dict[str, Any]) -> dict[str, Any]:
    """Convert overrides payload into normalized uppercase Cyrillic lookup sets."""
    return {
        "whitelist": {normalize_to_cyr_upper(w) for w in overrides.get("whitelistWords", []) if w},
        "blacklist": {normalize_to_cyr_upper(w) for w in overrides.get("blacklistWords", []) if w},
        "blacklist_prefixes": tuple(
            sorted({normalize_to_cyr_upper(p) for p in overrides.get("blacklistPrefixes", []) if p})
        ),
        "blacklist_lemmas": {normalize_to_cyr_upper(l) for l in overrides.get("blacklistLemmas", []) if l},
        "seed_blacklist": {normalize_to_cyr_upper(w) for w in overrides.get("seedBlacklistWords", []) if w},
    }


def get_stem_blacklisted_words(conn: sqlite3.Connection, blacklist_lemmas: set[str]) -> set[str]:
    """Return words whose sr.dic stem is in blacklist_lemmas."""
    if not blacklist_lemmas:
        return set()
    placeholders = ",".join("?" for _ in blacklist_lemmas)
    rows = conn.execute(
        f"SELECT DISTINCT word FROM srdic_sources WHERE stem IN ({placeholders})",
        tuple(blacklist_lemmas),
    ).fetchall()
    return {r[0] for r in rows}


def _parse_aff(aff_path: str) -> tuple[dict[int, tuple[bool, list[tuple[str, str]]]], dict[int, tuple[bool, list[tuple[str, str]]]]]:
    pfxs: dict[int, tuple[bool, list[tuple[str, str]]]] = {}
    sfxs: dict[int, tuple[bool, list[tuple[str, str]]]] = {}
    with open(aff_path, encoding="utf-8") as f:
        for line in f:
            parts = line.strip().split()
            if not parts:
                continue
            kind = parts[0]
            if kind in ("PFX", "SFX"):
                fid = int(parts[1])
                target = pfxs if kind == "PFX" else sfxs
                if parts[2] in ("Y", "N"):
                    target[fid] = (parts[2] == "Y", [])
                else:
                    strip = "" if parts[2] == "0" else parts[2]
                    add = "" if parts[3] == "0" else parts[3].split("/")[0]
                    target[fid][1].append((strip, add))
    return pfxs, sfxs


def _create_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE words (
            word TEXT PRIMARY KEY,
            lat_word TEXT NOT NULL,
            lat_ascii TEXT NOT NULL,
            length INTEGER NOT NULL,
            in_srdic INTEGER NOT NULL,
            via_pfx19 INTEGER NOT NULL,
            in_srlex INTEGER NOT NULL,
            base_accepted INTEGER NOT NULL,
            reason_code TEXT NOT NULL,
            reason_label TEXT NOT NULL,
            pos TEXT NOT NULL,
            lemma_cyr TEXT NOT NULL,
            lemma_lat TEXT NOT NULL,
            freq INTEGER NOT NULL,
            ekavian_pair TEXT NOT NULL
        );

        CREATE TABLE srdic_sources (
            word TEXT NOT NULL,
            stem TEXT NOT NULL,
            flags TEXT NOT NULL,
            is_headword INTEGER NOT NULL,
            via_pfx19 INTEGER NOT NULL
        );

        CREATE TABLE srlex_rows (
            lat_word TEXT NOT NULL,
            wordform TEXT NOT NULL,
            lemma TEXT NOT NULL,
            upos TEXT NOT NULL,
            msd TEXT NOT NULL,
            feats TEXT NOT NULL,
            freq INTEGER NOT NULL,
            pmw REAL NOT NULL
        );

        CREATE TABLE meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )


def _create_indexes(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE INDEX idx_words_lat ON words(lat_word);
        CREATE INDEX idx_words_ascii ON words(lat_ascii);
        CREATE INDEX idx_words_len_acc_freq ON words(length, base_accepted, freq DESC);
        CREATE INDEX idx_words_reason ON words(reason_code);
        CREATE INDEX idx_words_pos ON words(pos);
        CREATE INDEX idx_words_lemma_lat ON words(lemma_lat);
        CREATE INDEX idx_words_lemma_cyr ON words(lemma_cyr);

        CREATE INDEX idx_srdic_word ON srdic_sources(word);
        CREATE INDEX idx_srdic_stem ON srdic_sources(stem);

        CREATE INDEX idx_srlex_lat ON srlex_rows(lat_word);
        CREATE INDEX idx_srlex_lemma ON srlex_rows(lemma);
        """
    )


def build_index(force: bool = False, db_path: str = DB_PATH) -> dict[str, Any]:
    """Build SQLite lexicon database from sr.aff, sr.dic, and srLex_v1.3.gz."""
    if os.path.exists(db_path) and not force:
        return {"skipped": True, "dbPath": db_path}

    t0 = time.time()
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    tmp_db = db_path + ".tmp"
    if os.path.exists(tmp_db):
        os.remove(tmp_db)

    conn = sqlite3.connect(tmp_db)
    conn.execute("PRAGMA journal_mode=OFF;")
    conn.execute("PRAGMA synchronous=OFF;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    conn.execute("PRAGMA cache_size=-128000;")

    try:
        _create_schema(conn)

        pfxs, sfxs = _parse_aff(AFF_PATH)

        valid_cyr_forms: set[str] = set()
        pfx19_ne_forms: set[str] = set()
        srdic_batch: list[tuple[str, str, str, int, int]] = []
        batch_limit = 50000

        with open(DIC_PATH, encoding="utf-8") as f:
            next(f)
            for line in f:
                line = line.strip()
                if not line:
                    continue
                if "/" in line:
                    stem, flag_str = line.split("/", 1)
                    flags = [int(x) for x in flag_str.split(",") if x.isdigit()]
                else:
                    stem, flag_str, flags = line, "", []

                if not stem or stem[0].isupper() or not all(c in CYR_ALPHABET for c in stem):
                    continue

                is_dummy_propn = len(flags) > 0 and all(fl in REL_PROPN_FLAGS for fl in flags)
                stem_upper = stem.upper()
                # Track (word_upper, via_pfx19) -> is_headword per stem entry to avoid duplicate rows
                stem_forms: dict[tuple[str, int], int] = {}

                if not is_dummy_propn and MIN_INDEX_LEN <= len(stem) <= MAX_INDEX_LEN:
                    valid_cyr_forms.add(stem)
                    stem_forms[(stem_upper, 0)] = 1

                p_flags = [fl for fl in flags if fl in pfxs]
                s_flags = [fl for fl in flags if fl in sfxs]
                prefixes = [""]
                if 19 in p_flags and not is_dummy_propn:
                    prefixes.append("не")
                    ne_stem = "не" + stem
                    if MIN_INDEX_LEN <= len(ne_stem) <= MAX_INDEX_LEN:
                        valid_cyr_forms.add(ne_stem)
                        pfx19_ne_forms.add(ne_stem)
                        stem_forms[(ne_stem.upper(), 1)] = 0

                for fl in s_flags:
                    if 988 <= fl <= 1056:
                        continue
                    cross, rules = sfxs[fl]
                    use_pfxs = prefixes if cross else [""]
                    for strip, add in rules:
                        if strip and not stem.endswith(strip):
                            continue
                        base = stem[:-len(strip)] if strip else stem
                        suffixed = base + add
                        if not all(c in CYR_ALPHABET for c in suffixed):
                            continue
                        for p in use_pfxs:
                            w = p + suffixed
                            if MIN_INDEX_LEN <= len(w) <= MAX_INDEX_LEN:
                                valid_cyr_forms.add(w)
                                via_19 = 1 if p == "не" else 0
                                if via_19:
                                    pfx19_ne_forms.add(w)
                                key = (w.upper(), via_19)
                                if key not in stem_forms:
                                    stem_forms[key] = 0

                for (w_up, via_19), is_hw in stem_forms.items():
                    srdic_batch.append((w_up, stem_upper, flag_str, is_hw, via_19))
                if len(srdic_batch) >= batch_limit:
                    conn.executemany(
                        "INSERT INTO srdic_sources(word, stem, flags, is_headword, via_pfx19) VALUES (?, ?, ?, ?, ?)",
                        srdic_batch,
                    )
                    srdic_batch.clear()

        if srdic_batch:
            conn.executemany(
                "INSERT INTO srdic_sources(word, stem, flags, is_headword, via_pfx19) VALUES (?, ?, ?, ?, ?)",
                srdic_batch,
            )
            srdic_batch.clear()

        lat_to_cyr: dict[str, list[str]] = {}
        for cw in valid_cyr_forms:
            lat_to_cyr.setdefault(cyr_to_lat(cw), []).append(cw)

        accepted: dict[str, int] = {}
        allowed_ne_bases: set[str] = set()
        in_srlex_set: set[str] = set()
        best_allowed: dict[str, tuple[int, str, str]] = {}
        best_any: dict[str, tuple[int, str, str]] = {}
        srlex_batch: list[tuple[str, str, str, str, str, str, int, float]] = []

        with gzip.open(SRLEX_PATH, "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 8:
                    continue
                wf, lemma, msd, _, upos, feats, freq_s, pmw_s = parts
                wf_low = wf.lower()
                cws = lat_to_cyr.get(wf_low)
                if not cws:
                    continue
                fr = int(freq_s)
                pmw = float(pmw_s)
                srlex_batch.append((wf_low, wf, lemma, upos, msd, feats, fr, pmw))
                if len(srlex_batch) >= batch_limit:
                    conn.executemany(
                        "INSERT INTO srlex_rows(lat_word, wordform, lemma, upos, msd, feats, freq, pmw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        srlex_batch,
                    )
                    srlex_batch.clear()

                allowed = is_allowed_srlex(wf, lemma, msd, upos, feats)
                is_ne_base = upos in ("NOUN", "ADJ", "ADV")
                for cw in cws:
                    in_srlex_set.add(cw)
                    prev_any = best_any.get(cw)
                    if prev_any is None or fr > prev_any[0]:
                        best_any[cw] = (fr, upos, lemma)
                    if allowed:
                        if fr > accepted.get(cw, -1):
                            accepted[cw] = fr
                            best_allowed[cw] = (fr, upos, lemma)
                        if is_ne_base:
                            allowed_ne_bases.add(cw)

        if srlex_batch:
            conn.executemany(
                "INSERT INTO srlex_rows(lat_word, wordform, lemma, upos, msd, feats, freq, pmw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                srlex_batch,
            )
            srlex_batch.clear()

        # 1. Pravopis & Strict Ekavian on direct srLex-accepted lexicon
        pravopis_1, ijekavian_1 = filter_pravopis_and_ekavian_detailed(accepted)

        # 2. Expand valid не- (PFX 19) forms whose unprefixed NOUN/ADJ/ADV base survived
        pfx19_added: set[str] = set()
        for ne_word in sorted(pfx19_ne_forms):
            if ne_word.startswith("не") and ne_word not in accepted:
                base = ne_word[2:]
                if base in accepted and base in allowed_ne_bases:
                    accepted[ne_word] = max(1, accepted[base] // 20)
                    pfx19_added.add(ne_word)

        # 3. Re-apply strict Ekavian & Pravopis filters
        pravopis_2, ijekavian_2 = filter_pravopis_and_ekavian_detailed(accepted)

        pravopis_removed = {**pravopis_1, **pravopis_2}
        ijekavian_removed = {**ijekavian_1, **ijekavian_2}

        words_batch: list[tuple[Any, ...]] = []
        for cw in valid_cyr_forms:
            w_up = cw.upper()
            lat_w = cyr_to_lat(cw)
            lat_asc = cyr_to_lat_ascii(cw)
            length = len(cw)
            via_19 = 1 if cw in pfx19_ne_forms else 0
            in_lex = 1 if cw in in_srlex_set else 0

            ekavian_pair = ""
            if cw in accepted:
                base_acc = 1
                freq = accepted[cw]
                if cw in pfx19_added:
                    reason_code = "pfx19"
                    reason_label = f"Дозвољено: PFX 19 (не- + прихваћена основа {cw[2:].upper()})"
                    base_meta = best_allowed.get(cw[2:]) or best_any.get(cw[2:])
                    if cw in best_any:
                        _, pos, lemma_lat = best_any[cw]
                    elif base_meta:
                        _, pos, base_lemma_lat = base_meta
                        lemma_lat = ("ne" + base_lemma_lat) if base_lemma_lat else lat_w
                    else:
                        pos, lemma_lat = "", lat_w
                else:
                    reason_code = "srlex_direct"
                    reason_label = "Дозвољено: потврђено у sr.dic и srLex (номинатив/инфинитив, екавица)"
                    meta_row = best_allowed.get(cw) or best_any.get(cw)
                    pos = meta_row[1] if meta_row else ""
                    lemma_lat = meta_row[2] if meta_row else ""
            elif cw in ijekavian_removed:
                base_acc = 0
                pair = ijekavian_removed[cw]
                ekavian_pair = pair.upper()
                reason_code = "ijekavian"
                reason_label = format_ijekavian_reason(pair)
                meta_row = best_any.get(cw)
                freq = meta_row[0] if meta_row else 0
                pos = meta_row[1] if meta_row else ""
                lemma_lat = meta_row[2] if meta_row else ""
            elif cw in pravopis_removed:
                base_acc = 0
                reason_code = "pravopis"
                reason_label = pravopis_removed[cw]
                meta_row = best_any.get(cw)
                freq = meta_row[0] if meta_row else 0
                pos = meta_row[1] if meta_row else ""
                lemma_lat = meta_row[2] if meta_row else ""
            elif cw in in_srlex_set:
                base_acc = 0
                reason_code = "oblique_or_verb"
                reason_label = "Одбијено: у srLex само коси падежи, лични/радни глаголи, компаративи или властита имена"
                meta_row = best_any.get(cw)
                freq = meta_row[0] if meta_row else 0
                pos = meta_row[1] if meta_row else ""
                lemma_lat = meta_row[2] if meta_row else ""
            else:
                base_acc = 0
                reason_code = "not_in_srlex"
                reason_label = "Одбијено: постоји у sr.dic, али није потврђено у srLex корпусу"
                freq = 0
                pos = ""
                lemma_lat = ""

            lemma_cyr = lat_to_cyr_basic(lemma_lat) if lemma_lat else ""
            words_batch.append(
                (
                    w_up,
                    lat_w,
                    lat_asc,
                    length,
                    1,
                    via_19,
                    in_lex,
                    base_acc,
                    reason_code,
                    reason_label,
                    pos,
                    lemma_cyr,
                    lemma_lat.lower(),
                    freq,
                    ekavian_pair,
                )
            )
            if len(words_batch) >= batch_limit:
                conn.executemany(
                    "INSERT INTO words VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    words_batch,
                )
                words_batch.clear()

        if words_batch:
            conn.executemany(
                "INSERT INTO words VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                words_batch,
            )
            words_batch.clear()

        _create_indexes(conn)

        elapsed = time.time() - t0
        meta_items = [
            ("built_at", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
            ("build_seconds", f"{elapsed:.2f}"),
            ("total_indexed", str(len(valid_cyr_forms))),
            ("base_accepted", str(len(accepted))),
            ("min_len", str(MIN_INDEX_LEN)),
            ("max_len", str(MAX_INDEX_LEN)),
        ]
        conn.executemany("INSERT INTO meta(key, value) VALUES (?, ?)", meta_items)
        conn.commit()
    finally:
        conn.close()

    os.replace(tmp_db, db_path)
    return {
        "skipped": False,
        "dbPath": db_path,
        "elapsedSeconds": round(time.time() - t0, 2),
        "totalIndexed": len(valid_cyr_forms),
        "baseAccepted": len(accepted),
    }


def ensure_index(db_path: str = DB_PATH) -> None:
    """Ensure SQLite lexicon index exists, building it if missing."""
    if not os.path.exists(db_path):
        build_index(force=True, db_path=db_path)


def rebuild_dictionary_json(
    db_path: str = DB_PATH,
    overrides_path: str = OVERRIDES_PATH,
    out_path: str = PUBLIC_DICT_PATH,
) -> dict[str, Any]:
    """Compile public/dictionary.json (lengths 2..12) from SQLite + overrides.json."""
    t0 = time.time()
    ensure_index(db_path)
    overrides = load_overrides(overrides_path)
    ov = get_override_sets(overrides)

    conn = sqlite3.connect(db_path)
    try:
        stem_bl_words = get_stem_blacklisted_words(conn, ov["blacklist_lemmas"])
        rows = conn.execute(
            """
            SELECT word, length, base_accepted, lemma_cyr, freq
            FROM words
            WHERE length BETWEEN ? AND ?
              AND (base_accepted = 1 OR word IN (SELECT value FROM (SELECT NULL AS value WHERE 0)))
            """,
            (MIN_EXPORT_LEN, MAX_EXPORT_LEN),
        )
        # Fetch base_accepted words plus any whitelisted words present in words table
        wl = ov["whitelist"]
        bl = ov["blacklist"]
        bl_prefixes = ov["blacklist_prefixes"]
        bl_lemmas = ov["blacklist_lemmas"]
        seed_bl = ov["seed_blacklist"]

        accepted_freq: dict[str, int] = {}
        by_len: dict[int, list[str]] = {L: [] for L in range(MIN_EXPORT_LEN, MAX_EXPORT_LEN + 1)}

        query_sql = """
            SELECT word, length, base_accepted, lemma_cyr, freq
            FROM words
            WHERE length BETWEEN ? AND ?
              AND base_accepted = 1
        """
        for word, length, _base_acc, lemma_cyr, freq in conn.execute(query_sql, (MIN_EXPORT_LEN, MAX_EXPORT_LEN)):
            if word in wl:
                accepted_freq[word] = freq
                by_len[length].append(word)
                continue
            if word in bl:
                continue
            if bl_prefixes and word.startswith(bl_prefixes):
                continue
            if (lemma_cyr and lemma_cyr in bl_lemmas) or (word in stem_bl_words):
                continue
            accepted_freq[word] = freq
            by_len[length].append(word)

        # Include whitelisted words (both ones in `words` with base_accepted=0 and brand-new user words)
        if wl:
            valid_wl = [w for w in wl if is_cyrillic_word(w) and MIN_EXPORT_LEN <= len(w) <= MAX_EXPORT_LEN]
            if valid_wl:
                placeholders = ",".join("?" for _ in valid_wl)
                existing_wl = {
                    r[0]: r[1]
                    for r in conn.execute(
                        f"SELECT word, freq FROM words WHERE word IN ({placeholders})",
                        tuple(valid_wl),
                    ).fetchall()
                }
                for w in valid_wl:
                    if w not in accepted_freq:
                        accepted_freq[w] = max(1, existing_wl.get(w, 1))
                        by_len[len(w)].append(w)
    finally:
        conn.close()

    words_by_len: dict[str, str] = {}
    for length in range(MIN_EXPORT_LEN, MAX_EXPORT_LEN + 1):
        wl_bucket = by_len[length]
        wl_bucket.sort(key=lambda w: accepted_freq[w], reverse=True)
        words_by_len[str(length)] = "\n".join(wl_bucket)

    seeds_by_len: dict[str, str] = {}
    seed_counts: dict[str, int] = {}
    for length in SEED_LENGTHS:
        sl = [
            w
            for w in by_len[length]
            if accepted_freq[w] >= SEED_MIN_FREQ and w not in seed_bl
        ]
        sl.sort(key=lambda w: accepted_freq[w], reverse=True)
        seeds_by_len[str(length)] = "\n".join(sl)
        seed_counts[str(length)] = len(sl)

    total_words = len(accepted_freq)
    payload = {
        "meta": {
            "totalWords": total_words,
            "seedCounts": seed_counts,
            "rules": "Serbian Cyrillic headwords + nominative plural (Strict Ekavian + Pravopis)",
        },
        "wordsByLen": words_by_len,
        "seedsByLen": seeds_by_len,
    }

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp_path = out_path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, out_path)

    elapsed_ms = round((time.time() - t0) * 1000)
    return {
        "ok": True,
        "elapsedMs": elapsed_ms,
        "totalWords": total_words,
        "seedCounts": seed_counts,
        "outputPath": "public/dictionary.json",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Slagalica Dictionary Lab SQLite indexer")
    parser.add_argument("--build", action="store_true", help="Build lexicon.sqlite if missing")
    parser.add_argument("--force", action="store_true", help="Force rebuild of lexicon.sqlite")
    parser.add_argument("--rebuild-json", action="store_true", help="Rebuild public/dictionary.json from SQLite + overrides.json")
    args = parser.parse_args()

    if not args.build and not args.force and not args.rebuild_json:
        parser.print_help()
        return

    if args.build or args.force:
        res = build_index(force=args.force)
        print(json.dumps(res, ensure_ascii=False))

    if args.rebuild_json:
        res = rebuild_dictionary_json()
        print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
