"""Serbian Cyrillic/Latin conversion, srLex morphology, and Strict Ekavian/Pravopis rules."""

from __future__ import annotations

from collections.abc import Iterable, Mapping

CYR_ALPHABET = set("абвгдђежзијклљмнњопрстћуфхцчџш")
CYR_UPPER_ALPHABET = set("АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШ")

CYR_TO_LAT: dict[str, str] = {
    "а": "a",
    "б": "b",
    "в": "v",
    "г": "g",
    "д": "d",
    "ђ": "đ",
    "е": "e",
    "ж": "ž",
    "з": "z",
    "и": "i",
    "ј": "j",
    "к": "k",
    "л": "l",
    "љ": "lj",
    "м": "m",
    "н": "n",
    "њ": "nj",
    "о": "o",
    "п": "p",
    "р": "r",
    "с": "s",
    "т": "t",
    "ћ": "ć",
    "у": "u",
    "ф": "f",
    "х": "h",
    "ц": "c",
    "ч": "č",
    "џ": "dž",
    "ш": "š",
}

LAT_TO_CYR_SINGLE: dict[str, str] = {
    "a": "А",
    "b": "Б",
    "c": "Ц",
    "č": "Ч",
    "ć": "Ћ",
    "d": "Д",
    "đ": "Ђ",
    "e": "Е",
    "f": "Ф",
    "g": "Г",
    "h": "Х",
    "i": "И",
    "j": "Ј",
    "k": "К",
    "l": "Л",
    "m": "М",
    "n": "Н",
    "o": "О",
    "p": "П",
    "r": "Р",
    "s": "С",
    "š": "Ш",
    "t": "Т",
    "u": "У",
    "v": "В",
    "z": "З",
    "ž": "Ж",
}

LAT_TO_ASCII_TRANS = str.maketrans({
    "č": "c",
    "ć": "c",
    "đ": "dj",
    "š": "s",
    "ž": "z",
    "Č": "C",
    "Ć": "C",
    "Đ": "Dj",
    "Š": "S",
    "Ž": "Z",
})

# Hunspell flags from sr.aff / sr.dic representing relational adjectives / proper-noun-only tags
REL_PROPN_FLAGS = set(range(1057, 1215))

PRAVOPIS_BLACKLIST_PREFIXES = (
    "коњугациј",
    "коњугир",
    "коњункц",
    "коњунктив",
    "коњунктур",
    "ињекц",
    "ињектир",
    "ињектор",
    "наџив",
    "поџанр",
)

IJE_WORD_FINAL_IJEKAVIAN = {"двије", "прије", "послије", "малоприје", "најприје"}
JE_WORD_FINAL_IJEKAVIAN = {"обје", "горје", "загорје"}
SHORT_YAT_CLUSTERS = (
    ("бје", "бе"),
    ("вје", "ве"),
    ("дје", "де"),
    ("зје", "зе"),
    ("мје", "ме"),
    ("пје", "пе"),
    ("рје", "ре"),
    ("сје", "се"),
    ("тје", "те"),
    ("цје", "це"),
    ("штје", "ште"),
    ("ждје", "жде"),
)
EKAVIAN_NJE_EXCEPTIONS = {"мњење", "мњења"}
EKAVIAN_LJE_PREFIXES = (
    "одељењ",
    "запаљењ",
    "тегљењ",
    "уљењ",
    "грљен",
    "сељен",
    "стакљен",
    "цакљен",
)

_UNINFLECTED_UPOS_LABELS = {
    "ADP": "предлог",
    "CCONJ": "напоредни везник",
    "SCONJ": "зависни везник",
    "PART": "речца",
    "INTJ": "узвик",
}

_LAT_DIGRAPH_VARIANTS: dict[str, tuple[str, ...]] = {
    "lj": ("Љ", "ЛЈ"),
    "nj": ("Њ", "НЈ"),
    "dž": ("Џ", "ДЖ"),
    "dj": ("Ђ", "ДЈ"),
    "dz": ("ДЗ", "ДЖ", "Џ"),
}

_LAT_CHAR_VARIANTS: dict[str, tuple[str, ...]] = {
    "c": ("Ц", "Ч", "Ћ"),
    "s": ("С", "Ш"),
    "z": ("З", "Ж"),
}


def cyr_to_lat(word: str) -> str:
    """Convert Serbian Cyrillic word (any case) to lowercase Serbian Latin."""
    return "".join(CYR_TO_LAT.get(ch, ch) for ch in word.lower())


def lat_to_ascii(text: str) -> str:
    """Strip Serbian Latin diacritics (č/ć->c, đ->dj, š->s, ž->z)."""
    return text.translate(LAT_TO_ASCII_TRANS)


def cyr_to_lat_ascii(word: str) -> str:
    """Convert Serbian Cyrillic word to lowercase plain ASCII Latin."""
    return lat_to_ascii(cyr_to_lat(word))


def is_cyrillic_word(word: str) -> bool:
    """Return True if word is non-empty and consists solely of Serbian Cyrillic letters."""
    return bool(word) and all(ch in CYR_ALPHABET for ch in word.lower())


def lat_to_cyr_basic(text: str) -> str:
    """Deterministically transliterate Serbian Latin (e.g. srLex lemma) to uppercase Cyrillic."""
    low = text.strip().lower()
    out: list[str] = []
    i = 0
    n = len(low)
    while i < n:
        if i + 1 < n:
            pair = low[i : i + 2]
            if pair == "lj":
                out.append("Љ")
                i += 2
                continue
            if pair == "nj":
                out.append("Њ")
                i += 2
                continue
            if pair == "dž":
                out.append("Џ")
                i += 2
                continue
        ch = low[i]
        if ch.upper() in CYR_UPPER_ALPHABET:
            out.append(ch.upper())
        else:
            out.append(LAT_TO_CYR_SINGLE.get(ch, ch.upper()))
        i += 1
    return "".join(out)


def normalize_to_cyr_upper(text: str) -> str:
    """Normalize a Cyrillic or Latin word/prefix input to uppercase Cyrillic."""
    cleaned = text.strip()
    if not cleaned:
        return ""
    if all(ch in CYR_ALPHABET or ch in CYR_UPPER_ALPHABET for ch in cleaned):
        return cleaned.upper()
    return lat_to_cyr_basic(cleaned)


def query_to_cyr_patterns(query: str, max_variants: int = 64) -> list[str]:
    """Convert Cyrillic, accented Latin, or plain ASCII search input into uppercase Cyrillic variants."""
    raw = query.strip()
    if not raw:
        return []
    low = raw.lower()
    if all(ch in CYR_ALPHABET for ch in low):
        return [low.upper()]

    tokens: list[tuple[str, ...]] = []
    i = 0
    n = len(low)
    while i < n:
        if i + 1 < n:
            pair = low[i : i + 2]
            if pair in _LAT_DIGRAPH_VARIANTS:
                tokens.append(_LAT_DIGRAPH_VARIANTS[pair])
                i += 2
                continue
        ch = low[i]
        if ch in CYR_ALPHABET:
            tokens.append((ch.upper(),))
        elif ch in _LAT_CHAR_VARIANTS:
            tokens.append(_LAT_CHAR_VARIANTS[ch])
        elif ch in LAT_TO_CYR_SINGLE:
            tokens.append((LAT_TO_CYR_SINGLE[ch],))
        else:
            tokens.append((ch.upper(),))
        i += 1

    # Expand branching tokens left-to-right within the variant budget.
    variants = [""]
    for opts in tokens:
        if len(opts) == 1:
            variants = [v + opts[0] for v in variants]
            continue
        if len(variants) * len(opts) <= max_variants:
            variants = [v + opt for v in variants for opt in opts]
        else:
            room = max(1, max_variants // len(variants))
            chosen = opts[:room]
            variants = [v + opt for v in variants for opt in chosen][:max_variants]

    # Deduplicate while preserving priority order
    seen: set[str] = set()
    ordered: list[str] = []
    for v in variants:
        if v not in seen:
            seen.add(v)
            ordered.append(v)
    return ordered


def evaluate_srlex_row(wf: str, lemma: str, msd: str, upos: str, feats: str) -> tuple[bool, str]:
    """Evaluate a single srLex entry and return (allowed, Serbian explanation)."""
    if upos == "PROPN" or msd.startswith("Np"):
        return False, "Одбијено: властито име (PROPN)"
    if not wf or not lemma or wf[0].isupper() or lemma[0].isupper():
        return False, "Одбијено: велико почетно слово или неисправан унос"
    if upos == "NOUN":
        if "Case=Nom" in feats and ("Number=Sing" in feats or "Number=Plur" in feats):
            return True, "Дозвољено: именица у номинативу једнине/множине"
        return False, "Одбијено: именица у косом падежу"
    if upos == "ADJ":
        if "Case=Nom" in feats and "Degree=Pos" in feats:
            return True, "Дозвољено: придев у номинативу (позитив)"
        return False, "Одбијено: придев у косом падежу или компаративу"
    if upos in ("VERB", "AUX"):
        if "VerbForm=Inf" in feats:
            return True, "Дозвољено: глагол у инфинитиву"
        if "VerbForm=Conv" in feats or msd.startswith("Rr"):
            return False, "Одбијено: глаголски прилог"
        return False, "Одбијено: лични или радни глаголски облик (није инфинитив)"
    if upos == "ADV":
        if msd.startswith("Rgp") or feats == "_":
            return True, "Дозвољено: прилог (позитив)"
        return False, "Одбијено: прилог у компаративу или суперлативу"
    if upos in ("PRON", "DET"):
        if "Case=Nom" in feats or feats == "_":
            return True, "Дозвољено: заменица/одредница у номинативу"
        return False, "Одбијено: заменица/одредница у косом падежу"
    if upos == "NUM":
        if "Case=Nom" in feats or "Case=" not in feats:
            return True, "Дозвољено: број у номинативу или непроменљив"
        return False, "Одбијено: број у косом падежу"
    if upos in _UNINFLECTED_UPOS_LABELS:
        return True, f"Дозвољено: непроменљива реч ({_UNINFLECTED_UPOS_LABELS[upos]})"
    return False, f"Одбијено: неподржана врста речи ({upos})"


def is_allowed_srlex(wf: str, lemma: str, msd: str, upos: str, feats: str) -> bool:
    """Return True if a srLex reading passes morphological headword/nominative rules."""
    allowed, _ = evaluate_srlex_row(wf, lemma, msd, upos, feats)
    return allowed


def _replace_non_final(w: str, sub: str, repl: str) -> str:
    pos = 0
    while True:
        idx = w.find(sub, pos)
        if idx == -1:
            return w
        if idx + len(sub) < len(w):
            w = w[:idx] + repl + w[idx + len(sub) :]
            pos = idx + len(repl)
        else:
            pos = idx + 1


def find_ekavian_pair(w: str, lexicon: Mapping[str, object] | set[str]) -> str | None:
    """Return matching lowercase Ekavian pair if `w` (lowercase Cyrillic) is Ijekavian, else None."""
    if w in IJE_WORD_FINAL_IJEKAVIAN:
        cand = w[:-3] + "е"
        return cand if cand in lexicon else None
    if w in JE_WORD_FINAL_IJEKAVIAN or w.endswith("гдје"):
        cand = w[:-2] + "е"
        return cand if cand in lexicon else None

    # Non-final long yat (ије -> е)
    if "ије" in w:
        idx = w.find("ије")
        while idx != -1:
            if idx + 3 < len(w):
                cand = w[:idx] + "е" + w[idx + 3 :]
                if cand in lexicon:
                    return cand
            idx = w.find("ије", idx + 1)
        if not w.endswith("ије"):
            cand = w.replace("ије", "е")
            if cand in lexicon:
                return cand

    # Non-final short-yat clusters (excluding ље/ње)
    for cl, repl in SHORT_YAT_CLUSTERS:
        if cl in w:
            idx = w.find(cl)
            while idx != -1:
                if idx + len(cl) < len(w):
                    cand = w[:idx] + repl + w[idx + len(cl) :]
                    if cand in lexicon:
                        return cand
                idx = w.find(cl, idx + 1)

    # Non-final ље -> ле (guarding genuine Ekavian jotovanje stems & word-final -ље)
    if "ље" in w and not w.startswith(EKAVIAN_LJE_PREFIXES):
        idx = w.find("ље")
        while idx != -1:
            if idx + 2 < len(w):
                cand = w[:idx] + "ле" + w[idx + 2 :]
                if cand in lexicon:
                    return cand
            idx = w.find("ље", idx + 1)

    # Non-final ње -> не (guarding genuine Ekavian мњење/мњења & word-final -ње)
    if "ње" in w and w not in EKAVIAN_NJE_EXCEPTIONS:
        idx = w.find("ње")
        while idx != -1:
            if idx + 2 < len(w):
                cand = w[:idx] + "не" + w[idx + 2 :]
                if cand in lexicon:
                    return cand
            idx = w.find("ње", idx + 1)

    # Multi-cluster yat normalization (e.g. бјесњети->беснети, овјековјечен->овековечен)
    norm = w
    if "ије" in norm and not norm.endswith("ије"):
        norm = norm.replace("ије", "е")
    for cl, repl in SHORT_YAT_CLUSTERS:
        if cl in norm:
            norm = _replace_non_final(norm, cl, repl)
    if "ље" in norm and not norm.startswith(EKAVIAN_LJE_PREFIXES):
        norm = _replace_non_final(norm, "ље", "ле")
    if "ње" in norm and norm not in EKAVIAN_NJE_EXCEPTIONS:
        norm = _replace_non_final(norm, "ње", "не")
    if norm != w and norm in lexicon:
        return norm

    return None


def is_ijekavian_variant(w: str, lexicon: Mapping[str, object] | set[str]) -> bool:
    """Return True if lowercase Cyrillic `w` has a corresponding Ekavian form in `lexicon`."""
    return find_ekavian_pair(w, lexicon) is not None


def format_ijekavian_reason(ekavian_pair: str) -> str:
    """Format Serbian reason label for an Ijekavian match."""
    return f"Ијекавски облик (екавски парњак: {ekavian_pair.upper()})"


def check_pravopis_rejection(
    w: str,
    lexicon: Mapping[str, object] | set[str],
    blacklist_prefixes: Iterable[str] = PRAVOPIS_BLACKLIST_PREFIXES,
) -> str | None:
    """Return Serbian rejection reason if `w` (lowercase) violates Pravopis doublet/prefix rules."""
    prefixes = tuple(blacklist_prefixes)
    if w.startswith(prefixes):
        return "Неправописни префикс (ињекц-/коњуг-/наџив-/поџанр-)"
    if "њ" in w:
        cand = w.replace("њ", "нј")
        if cand in lexicon:
            return f"Правописни дублет са њ уместо нј (исправно: {cand.upper()})"
    if "џ" in w:
        cand = w.replace("џ", "дж")
        if cand in lexicon:
            return f"Правописни дублет са џ уместо дж (исправно: {cand.upper()})"
    return None


def filter_pravopis_and_ekavian_detailed(
    lexicon: dict[str, int],
) -> tuple[dict[str, str], dict[str, str]]:
    """Apply Pravopis and Strict Ekavian filters in-place, returning removal details.

    Returns:
        (pravopis_removed: {word: reason}, ijekavian_removed: {word: ekavian_pair})
    """
    pravopis_removed: dict[str, str] = {}
    for w in sorted(lexicon):
        reason = check_pravopis_rejection(w, lexicon)
        if reason is not None:
            pravopis_removed[w] = reason
    for w in pravopis_removed:
        lexicon.pop(w, None)

    snapshot = dict(lexicon)
    ijekavian_removed: dict[str, str] = {}
    for w in sorted(snapshot):
        pair = find_ekavian_pair(w, snapshot)
        if pair is not None:
            ijekavian_removed[w] = pair
    for w in ijekavian_removed:
        lexicon.pop(w, None)

    return pravopis_removed, ijekavian_removed


def filter_pravopis_and_ekavian(lexicon: dict[str, int]) -> tuple[list[str], list[str]]:
    """Apply Pravopis and Strict Ekavian filters in-place, returning sorted removed word lists."""
    pravopis_map, ijekavian_map = filter_pravopis_and_ekavian_detailed(lexicon)
    return list(pravopis_map.keys()), list(ijekavian_map.keys())
