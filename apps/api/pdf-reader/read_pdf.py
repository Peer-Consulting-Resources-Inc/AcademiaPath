"""AP-REBUILD-01B: reads the pages of one PDF and prints their content as JSON, one line per page.

    read_pdf.py --first 1 --last 20 --budget-ms 12000 < file.pdf

The API runs this script as a separate process (apps/api/src/documents/pdf-reader.ts) with an empty environment. The PDF
arrives on standard input; nothing in it is executed. Before the first byte is parsed the process gives up what it does
not need: limited memory, no network, no writing, and no reading outside its own program files (see lock_down).

Per page: the text layer with its layout (pdfplumber / pdfminer.six) and tables; only when a page has no usable text
layer, the page is rendered (pypdfium2) and read with Tesseract (English and Spanish). Everything that needs the whole
document (heading levels, running headers, front matter) happens afterwards, in documents/pdf-structure.ts.

Output lines: {"type": "document", ...}, then {"type": "page", ...} in page order, then {"type": "end"}. Lines are
flushed one by one, so pages that were read are kept when the process has to be stopped.
"""

import os
import sys

HOME = os.path.dirname(os.path.abspath(__file__))
READER_DIR = os.environ.get("PDF_READER_DIR") or HOME
sys.path.insert(0, os.path.join(READER_DIR, "lib"))

import argparse
import bisect
import ctypes
import io
import json
import re
import resource
import signal
import statistics
import struct
import subprocess
import time

OUTPUT_VERSION = 1
TESSERACT = os.path.join(READER_DIR, "bin", "tesseract")
TESSDATA = os.path.join(READER_DIR, "tessdata")

# OCR
RENDER_DPI = 200
MAX_PIXELS = 9_000_000
# A page read by OCR below this mean word confidence (0-100) is left out.
MIN_CONFIDENCE = 60
# Words below this are noise (specks, pictures), not text.
MIN_WORD_CONFIDENCE = 30
MIN_OCR_WORDS = 4
# At least this many marks taken for words, none of them readable: a poor scan rather than a photograph.
MIN_SCAN_MARKS = 12
# Words in a paragraph from which it is running text rather than a name or a label.
RUNNING_WORDS = 8
# Above the first share of pictures a page has some; above the second, what is printed is a picture with words on it.
SOME_PICTURES, PICTURE_PAGE = 0.1, 0.25

# Text layer
MIN_TEXT_CHARS = 3
MAX_GARBLED = 0.15
MAX_PAGE_CHARS = 60_000
# A wider gap than this between two letters, in type sizes, starts a new word, in running text and in tables. Files with
# tight spacing and no space characters leave little more than this between words; letters set wide apart stay below it.
WORD_GAP = 0.13
# Points: text this large is a title even where a page has nothing smaller.
TITLE_SIZE = 18

# One page may take this long in all, and its text layer this much of it. The API stops the process a little later.
PAGE_TIMEOUT_S = 14
TEXT_TIMEOUT_S = 7


class PageTimeout(Exception):
    pass


# ----------------------------------------------------------------------------------------------------------------------
# Giving up rights


def _landlock(paths):
    """Only files below `paths` can be read or executed, and nothing can be written (Linux 5.13+)."""
    libc = ctypes.CDLL(None, use_errno=True)
    execute, write_file, read_file, read_dir = 1, 2, 4, 8
    handled = (1 << 13) - 1
    attributes = ctypes.create_string_buffer(struct.pack("Q", handled))
    ruleset = libc.syscall(444, attributes, ctypes.c_size_t(8), 0)
    if ruleset < 0:
        return False
    try:
        for path in paths:
            try:
                handle = os.open(path, os.O_PATH | os.O_CLOEXEC)
            except OSError:
                continue
            allowed = execute | read_file | read_dir if os.path.isdir(path) else execute | read_file
            if path == "/dev/null":
                allowed = read_file | write_file
            rule = ctypes.create_string_buffer(struct.pack("=Qi", allowed, handle))
            libc.syscall(445, ruleset, 1, rule, 0)
            os.close(handle)
        return libc.syscall(446, ruleset, 0) == 0
    finally:
        os.close(ruleset)


def _no_sockets():
    """A seccomp filter: no socket can be created, here or in Tesseract."""
    # socket, socketpair, connect, io_uring_setup per architecture (AUDIT_ARCH value).
    calls = {"x86_64": (0xC000003E, (41, 53, 42, 425)), "aarch64": (0xC00000B7, (198, 199, 203, 425))}.get(os.uname().machine)
    if not calls:
        return False
    arch, numbers = calls
    load, jump_equal, jump_greater, give = 0x20, 0x15, 0x35, 0x06
    kill, refuse, allow = 0x80000000, 0x00050000 | 1, 0x7FFF0000
    program = [(load, 0, 0, 4), (jump_equal, 1, 0, arch), (give, 0, 0, kill), (load, 0, 0, 0)]
    # The x32 numbers of x86-64 would go round the list.
    program.append((jump_greater, len(numbers) + 1, 0, 0x40000000))
    for index, number in enumerate(numbers):
        program.append((jump_equal, len(numbers) - index, 0, number))
    program += [(give, 0, 0, allow), (give, 0, 0, refuse)]
    code = ctypes.create_string_buffer(b"".join(struct.pack("HBBI", *entry) for entry in program))

    class Program(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ushort), ("filter", ctypes.c_void_p)]

    libc = ctypes.CDLL(None, use_errno=True)
    target = Program(len(program), ctypes.cast(code, ctypes.c_void_p))
    return libc.prctl(22, 2, ctypes.byref(target), 0, 0) == 0


def lock_down(memory_mb):
    """Limits first, then the kernel's own guards where it has them, then a Python-level guard everywhere."""
    for kind, value in ((resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 0), (resource.RLIMIT_NOFILE, 64)):
        resource.setrlimit(kind, (value, value))
    if memory_mb:
        resource.setrlimit(resource.RLIMIT_AS, (memory_mb * 1024 * 1024, memory_mb * 1024 * 1024))
    network = files = False
    if sys.platform == "linux":
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.prctl(38, 1, 0, 0, 0) == 0:
            library = os.path.dirname(os.__file__)
            files = _landlock([READER_DIR, HOME, library, "/lib", "/lib64", "/usr/lib", "/usr/local/lib", "/etc/ld.so.cache", "/dev/null", "/dev/urandom"])
            network = _no_sockets()

    def guard(event, arguments):
        if event.startswith("socket.") or event in ("os.system", "os.exec", "os.fork", "ctypes.dlopen/remote"):
            raise PermissionError(event)
        if event == "subprocess.Popen" and arguments[0] != TESSERACT:
            raise PermissionError(event)
        # A number is a pipe that is already open (to Tesseract), not a file.
        if event == "open" and not isinstance(arguments[0], int) and isinstance(arguments[1], str) and any(flag in arguments[1] for flag in "wax+"):
            raise PermissionError(event)

    sys.addaudithook(guard)
    return {"network": "kernel" if network else "python", "files": "kernel" if files else "python"}


# ----------------------------------------------------------------------------------------------------------------------
# Text checks

BULLET_CHARS = "•▪◦●■‣·∙○◆►➢✓✔❖\uf0b7\uf0a7\uf0d8\uf076\uf0fc"
BULLET = re.compile(r"^(?:[" + BULLET_CHARS + r"]\s*|[-–—*]\s+|o\s+(?=[^\W\d_]))(?=\S)")
LONE_BULLET = re.compile(r"^(?:[" + BULLET_CHARS + r"]|[-–—*o])$")
NUMBERED = re.compile(r"^\(?(\d{1,2})[.)]\s+(?=\S)")
LETTERED = re.compile(r"^\(?([a-h])\)\s+(?=\S)")
CAPTION = re.compile(r"^(?:figure|fig\.|figura|table|tabla|cuadro|chart|gr[aá]fico|image|imagen|illustration|ilustraci[oó]n)\s*\d+(?:[.\-]\d+)*\s*(?:[.:–—-]\s*|\s+(?=[A-ZÁÉÍÓÚÑ]))", re.I)
EXAMPLE = re.compile(r"^(?:(?:worked |practical )?examples?(?:\s+\d+)?|case study(?:\s+\d+)?|case|ejemplos?(?:\s+pr[aá]cticos?)?(?:\s+\d+)?|caso(?:\s+(?:pr[aá]ctico|de estudio))?(?:\s+\d+)?)(?:\s*[:.–—]|\s+-)\s*\S", re.I)
EXAMPLE_TITLE = re.compile(r"^(?:(?:worked |practical )?example(?:\s+\d+)?|case study(?:\s+\d+)?|ejemplo(?:\s+pr[aá]ctico)?(?:\s+\d+)?|caso (?:pr[aá]ctico|de estudio)(?:\s+\d+)?)\s*[:.]?$", re.I)
CALLOUT = re.compile(r"^(?:note|important|tip|warning|caution|remember|key idea|did you know|nota|importante|consejo|atenci[oó]n|advertencia|cuidado|recuerde|recuerda|idea clave|sab[ií]as que)\s*[:!?.–—-]\s*\S", re.I)
CHAPTER = re.compile(r"^(?:module|m[oó]dulo|chapter|cap[ií]tulo|unit|unidad|lesson|lecci[oó]n|part|parte)\s+(?:\d{1,2}|[ivx]{1,5})\b", re.I)
# "Shift leader: the person who …": one entry of a list of names and what they mean, with or without a bullet.
NAMED = re.compile(r"^[^\W\d_][^:.!?]{1,59}:\s+\S")
# "Shelf labels ........ 12": one entry of a table of contents.
LEADER = re.compile(r"(?:(?:\.\s?){3,}|…+|(?:·\s?){3,})\s*\d{1,4}$")
SENTENCE_END = re.compile(r"[.!?…][\"'”’)\]]?$")
COMMON_WORDS = frozenset(
    "the of and to in is for that with as are on be by an or this from it at a "
    "de la el que en y a los las del se un una por con para es al lo su como o".split()
)


def is_garbled(char):
    code = ord(char)
    return code == 0xFFFD or 0xD800 <= code <= 0xF8FF or (code < 32 and char not in "\t\n\r") or 0x7F <= code < 0xA0


def garbled_ratio(texts, count):
    """Share of characters that are not readable text; a whole page of impossible words counts as unreadable."""
    if not count:
        return 0.0
    bad = 0
    for text in texts:
        if text.startswith("(cid:"):
            bad += 1
        elif len(text) == 1 and text not in BULLET_CHARS and is_garbled(text):
            bad += 1
    return bad / count


def impossible_words(words):
    """A text layer whose letters are mapped to the wrong characters ("Wkh txlfn"): letters, but no language."""
    letters = [word.lower() for word in words if word.isalpha() and len(word) > 1]
    if len(letters) < 40:
        return False
    common = sum(1 for word in letters if word in COMMON_WORDS) / len(letters)
    joined = "".join(letters)
    vowels = sum(1 for char in joined if char in "aeiouáéíóúü") / len(joined)
    return common < 0.02 and not 0.3 <= vowels <= 0.56


def is_named(text):
    named = NAMED.match(text)
    return bool(named) and text[0].isupper() and len(text[: text.index(":")].split()) <= 6


def clean_text(text):
    text = "".join(" " if char in "\t\r\n\u00a0\u2028\u2029" else char for char in text if char in "\t\r\n" or not is_garbled(char) or char in BULLET_CHARS)
    return re.sub(r"\s+", " ", text).strip()


# ----------------------------------------------------------------------------------------------------------------------
# Layout: words -> rows -> columns -> lines -> blocks. A word is (x0, x1, top, bottom, size, bold, text, print order).


def rows_of(words):
    """Words on one baseline, left to right, from the top of the page."""
    rows = []
    for word in sorted(words, key=lambda item: ((item[2] + item[3]) / 2, item[0])):
        middle = (word[2] + word[3]) / 2
        if rows:
            last = rows[-1]
            if abs(middle - last["middle"]) <= 0.45 * min(word[4], last["size"]):
                last["words"].append(word)
                continue
        rows.append({"middle": middle, "size": word[4], "words": [word]})
    for row in rows:
        row["words"].sort(key=lambda item: item[0])
    return [row["words"] for row in rows]


def find_gutter(rows, body):
    """The x of the white strip between two text columns, or None."""
    left = min(row[0][0] for row in rows)
    right = max(max(word[1] for word in row) for row in rows)
    width = right - left
    if width < 12 * body or len(rows) < 6:
        return None
    best = None
    run = None
    position = left + 0.2 * width
    step = max(2.0, width / 200)
    while position <= right - 0.2 * width:
        blocked = lefts = rights = 0
        left_top = right_top = float("inf")
        left_bottom = right_bottom = 0.0
        for row in rows:
            before = after = None
            crossing = False
            for word in row:
                if word[1] <= position:
                    before = word
                elif word[0] >= position:
                    after = after or word
                else:
                    crossing = True
                    break
            if crossing or (before and after and after[0] - before[1] < 0.9 * body):
                blocked += 1
                continue
            if before:
                lefts += 1
                left_top, left_bottom = min(left_top, before[2]), max(left_bottom, before[3])
            if after:
                rights += 1
                right_top, right_bottom = min(right_top, after[2]), max(right_bottom, after[3])
        overlap = min(left_bottom, right_bottom) - max(left_top, right_top)
        shorter = min(left_bottom - left_top, right_bottom - right_top)
        fits = lefts >= 4 and rights >= 4 and blocked <= 0.35 * len(rows) and shorter > 0 and overlap >= 0.5 * shorter
        if fits:
            run = (run[0], position, min(run[2], blocked)) if run else (position, position, blocked)
        if (not fits or position + step > right - 0.2 * width) and run:
            # The widest strip among those crossed by the fewest rows.
            if best is None or (run[2], -(run[1] - run[0])) < (best[2], -(best[1] - best[0])):
                best = run
            run = None
        position += step
    return (best[0] + best[1]) / 2 if best else None


def is_prose(parts, low, high):
    """Whether one side of a gutter reads as running text (long lines) rather than table cells."""
    widths = [part[-1][1] - part[0][0] for part in parts]
    counts = [len(part) for part in parts]
    span = max(1.0, high - low)
    return statistics.median(widths) / span >= 0.5 and statistics.median(counts) >= 3


def split_rows(rows, gutter):
    """Rows cut at the gutter: ('span', row), or ('left' | 'right', part)."""
    out = []
    for row in rows:
        left = [word for word in row if word[1] <= gutter]
        right = [word for word in row if word[0] >= gutter]
        if len(left) + len(right) < len(row) or (left and right and right[0][0] - left[-1][1] < 0.9 * row[0][4]):
            out.append(("span", row))
            continue
        if left:
            out.append(("left", left))
        if right:
            out.append(("right", right))
    return out


def reading_order(rows, body, depth=0):
    """Column lists in reading order: a full-width row ends the columns above it."""
    gutter = find_gutter(rows, body) if depth < 3 and rows else None
    if gutter is None:
        return [rows] if rows else []
    parts = split_rows(rows, gutter)
    lefts = [part for side, part in parts if side == "left"]
    rights = [part for side, part in parts if side == "right"]
    low = min(row[0][0] for row in rows)
    high = max(row[-1][1] for row in rows)
    if not lefts or not rights or not (is_prose(lefts, low, gutter) and is_prose(rights, gutter, high)):
        return [rows]
    out = []
    span, left, right = [], [], []

    def flush():
        for group in (left, right):
            if group:
                out.extend(reading_order(list(group), body, depth + 1))
                group.clear()

    for side, part in parts:
        if side == "span":
            if left or right:
                flush()
            span.append(part)
        else:
            if span:
                out.append(list(span))
                span.clear()
            (left if side == "left" else right).append(part)
    flush()
    if span:
        out.append(list(span))
    return out


def line_of(row):
    weights = {}
    bold = 0
    letters = 0
    for word in row:
        length = len(word[6])
        weights[word[4]] = weights.get(word[4], 0) + length
        letters += length
        bold += length if word[5] else 0
    return {
        "text": " ".join(word[6] for word in row),
        "x0": row[0][0],
        "x1": max(word[1] for word in row),
        "top": min(word[2] for word in row),
        "bottom": max(word[3] for word in row),
        "size": max(weights.items(), key=lambda item: (item[1], item[0]))[0],
        "bold": letters > 0 and bold >= 0.9 * letters,
        "first": row[0][1] - row[0][0],
        # Where the text of a list item starts, for its wrapped lines.
        "hang": row[1][0] if len(row) > 1 else row[0][0],
    }


# Tables without ruling lines (the rules of documents/tables.ts): rows whose pieces line up in columns with clear space.
# In type sizes: the space between two columns, and the most between two printed rows of one table.
COLUMN_GAP = 0.7
MAX_ROW_GAP = 3.4
LIST_MARKER = re.compile(r"^(?:[^\w]{1,2}|\d{1,2}[.)]|[a-z][.)])$", re.I)
LISTED = re.compile(r"^(?:[^\w\s(\"'¿¡]{1,2}|\d{1,2}[.)])\s+\S")
ROW_SEPARATOR = " · "


def pieces_of(row):
    """The parts of a printed row that stand apart: (x0, x1, text, bold, print order, words). A list marker stays with its text."""
    size = max(word[4] for word in row)
    groups = []
    for word in row:
        right = max((member[1] for member in groups[-1]), default=0) if groups else 0
        if groups and (word[0] - right < COLUMN_GAP * size or (len(groups) == 1 and LIST_MARKER.match(" ".join(member[6] for member in groups[0])))):
            groups[-1].append(word)
        else:
            groups.append([word])
    return [(group[0][0], max(word[1] for word in group), " ".join(word[6] for word in group), all(word[5] for word in group), group[0][7], group) for group in groups]


def columns_of(rows):
    """Where a group of rows prints: stretches of the page with clear space between them in every row."""
    size = max(row["size"] for row in rows)
    spans = []
    for x0, x1, *_rest in sorted(piece for row in rows for piece in row["pieces"]):
        if spans and x0 - spans[-1][1] < COLUMN_GAP * size:
            spans[-1][1] = max(spans[-1][1], x1)
        else:
            spans.append([x0, x1])
    return spans


def in_column(row, span):
    return [piece for piece in row["pieces"] if span[0] - 0.01 <= piece[0] <= span[1]]


def table_rows(rows, columns):
    """The table's rows with wrapped cells joined; None when the printed rows cannot be told apart."""
    size = max(row["size"] for row in rows)
    gaps = [after["y"] - before["y"] for before, after in zip(rows, rows[1:])]
    # Cells centred on taller ones print between the lines of the others: a line's normal height is then assumed.
    tightest = min(gaps)
    leading = 1.2 * size if tightest < 0.9 * size else tightest
    spaced = any(gap > leading * 1.25 for gap in gaps)
    if not spaced and (tightest < 0.9 * size or prose_columns(rows, columns)):
        return None
    out = []
    for index, row in enumerate(rows):
        cells = [" ".join(piece[2] for piece in in_column(row, span)) for span in columns]
        filled = sum(1 for cell in cells if cell)
        # With space between the rows, close lines are one row; without, a line that has no first cell goes on with the last.
        goes_on = index > 0 and gaps[index - 1] <= leading * 1.25 if spaced else not cells[0] or (filled == 1 and cells[0][0].islower())
        if out and goes_on:
            out[-1] = [" ".join(part for part in pair if part) for pair in zip(out[-1], cells)]
        else:
            out.append(cells)
    complete = sum(1 for cells in out if sum(1 for cell in cells if cell) >= 2)
    return out if complete >= 2 and complete >= 0.7 * len(out) else None


def prose_columns(rows, columns):
    """Whether every column holds lines of text rather than names and figures."""
    for span in columns:
        pieces = [piece for row in rows for piece in in_column(row, span)]
        if sum(len(piece[2].split()) for piece in pieces) / max(1, len(pieces)) < 4:
            return False
    return True


def running_text(rows, columns):
    """Lists side by side, or columns of long lines printed one whole column after the other: a page in columns."""
    by_column = [[piece for row in rows for piece in in_column(row, span)] for span in columns]
    if sum(1 for pieces in by_column if 2 * sum(1 for piece in pieces if LISTED.match(piece[2])) >= len(pieces)) >= 2:
        return True
    if not prose_columns(rows, columns):
        return False
    return all(min(piece[4] for piece in after) > max(piece[4] for piece in before) for before, after in zip(by_column, by_column[1:]))


def loose_table(rows, start):
    """
    What starts at `rows[start]` and has no ruling lines: {"table", "bold", "count"}, with one cell per printed row when the
    rows cannot be told apart; {"columns", "count"} for text in columns; or None.
    """

    def printed(row):
        return {"y": statistics.median((word[2] + word[3]) / 2 for word in row), "size": max(word[4] for word in row), "pieces": pieces_of(row)}

    first = printed(rows[start])
    if len(first["pieces"]) < 2:
        return None
    own = [first]
    columns = columns_of(own)
    for row in rows[start + 1 : start + 200]:
        following, last = printed(row), own[-1]
        if following["y"] - last["y"] > MAX_ROW_GAP * max(following["size"], last["size"]):
            break
        wider = columns_of([*own, following])
        if len(wider) < 2 or len(wider) < len(columns):
            break
        # Text set in another size is no longer the table.
        if len(following["pieces"]) == 1 and abs(following["size"] - last["size"]) > 0.15 * following["size"]:
            break
        columns = wider
        own.append(following)

    # A short line of text under the table lines up with its first column: it is not a row.
    while len(own) > 1 and len(own[-1]["pieces"]) == 1 and in_column(own[-1], columns[0]) and own[-1]["y"] - own[-2]["y"] > 1.3 * own[-1]["size"]:
        own.pop()
    columns = columns_of(own)
    filled = sum(1 for row in own for span in columns if in_column(row, span))
    if sum(1 for row in own if len(row["pieces"]) >= 2) < 3 or len(columns) < 2 or filled < 0.45 * len(own) * len(columns):
        return None
    if running_text(own, columns):
        parts = [[[word for piece in in_column(row, span) for word in piece[5]] for row in own] for span in columns]
        return {"columns": [[part for part in column if part] for column in parts], "count": len(own)}
    cells = table_rows(own, columns)
    bold = all(piece[3] for piece in own[0]["pieces"]) and not any(row["pieces"][-1][3] for row in own[1:] if len(row["pieces"]) > 1)
    if cells is None:
        cells, bold = [[ROW_SEPARATOR.join(piece[2] for piece in row["pieces"])] for row in own], False
    return {"table": [[clean_text(cell) for cell in row] for row in cells], "bold": bold, "count": len(own)}


def kind_of(text):
    if CAPTION.match(text) and len(text.split()) <= 40:
        return "caption"
    if EXAMPLE.match(text):
        return "example"
    if CALLOUT.match(text):
        return "callout"
    return "paragraph"


def join_lines(text, following):
    if re.search(r"[^\W\d_]-$", text) and re.match(r"[^\W\d_]", following):
        return text[:-1] + following if following[0].islower() else text + following
    if text.endswith("\u00ad"):
        return text[:-1] + following
    return f"{text} {following}"


def blocks_of(rows, body, height):
    """Lines of one column into paragraphs, list items and unruled tables."""
    blocks = []
    lines = []
    index = 0
    while index < len(rows):
        found = loose_table(rows, index)
        if found:
            last = index + found["count"]
            if "columns" in found:
                # Text side by side is read column by column, between what stands above and below it.
                parts = [rows[:index], *found["columns"], rows[last:]]
                return [block for part in parts if part for block in blocks_of(part, body, height)]
            lines.append({"table": found["table"], "header": found["bold"], "top": rows[index][0][2], "bottom": rows[last - 1][0][3]})
            index = last
            continue
        lines.append(line_of(rows[index]))
        index += 1
    texts = [line for line in lines if "table" not in line]
    gaps = [after["top"] - before["top"] for before, after in zip(texts, texts[1:]) if 0 < after["top"] - before["top"] < 3 * max(before["size"], after["size"])]
    # The usual distance between two lines of a paragraph.
    leading = statistics.median_low(gaps) if gaps else 1.2 * body

    current = None

    def close():
        nonlocal current
        if current:
            blocks.append(current)
        current = None

    # The right edge that lines of one run reach: a word that would still have fitted means a deliberate new line.
    run_right = {}
    start = 0
    for position in range(1, len(lines) + 1):
        ends = position == len(lines) or "table" in lines[position] or "table" in lines[position - 1]
        if not ends:
            before, after = lines[position - 1], lines[position]
            ends = after["top"] - before["top"] > 1.45 * max(leading, 1.05 * before["size"]) or abs(after["size"] - before["size"]) > 0.6
        if ends:
            right = max((line["x1"] for line in lines[start:position] if "table" not in line), default=0)
            for member in range(start, position):
                run_right[member] = (right, start)
            start = position

    previous = None
    for position, line in enumerate(lines):
        if "table" in line:
            close()
            blocks.append({"type": "table", "rows": line["table"], "header": line["header"], "text": "", "size": body, "bold": False, "top": line["top"], "bottom": line["bottom"]})
            previous = None
            continue
        text = line["text"]
        bullet = BULLET.match(text)
        numbered = NUMBERED.match(text)
        lettered = LETTERED.match(text)
        same_run = previous is not None and run_right[position][1] == run_right[position - 1][1]
        joined = False
        if current and previous and same_run and line["bold"] == previous["bold"] and not (bullet or numbered or lettered or LEADER.search(previous["text"])):
            right = run_right[position][0]
            space = 0.3 * line["size"]
            fitted = previous["x1"] + space + line["first"] <= right - 0.6 * line["size"]
            starts_low = text[:1].islower()
            ends = bool(SENTENCE_END.search(previous["text"])) or previous["text"].endswith(":")
            # A title goes on over several lines, numbered or not; one alone on its page sets that page's own text size.
            large = line["size"] > 1.1 * body or line["bold"]
            goes_on = not ends and (starts_low or not fitted or abs((line["x0"] + line["x1"]) - (previous["x0"] + previous["x1"])) < 0.8 * line["size"])
            if current["type"] == "list_item":
                # A wrapped list item continues under its text (or at the margin when it goes on in lower case).
                hanging = line["x0"] >= current["hang"] - 0.6 * line["size"]
                joined = (hanging or starts_low) and not (ends and fitted) or (current["ordered"] and (large or line["size"] >= TITLE_SIZE) and goes_on)
            elif large:
                joined = goes_on
            else:
                indented = line["x0"] > previous["x0"] + 0.8 * line["size"] and ends
                # Each "Name: what it is" is a paragraph of its own, also where the line above it is full.
                named = is_named(text) and (ends or is_named(current["text"]))
                joined = not indented and not named and (starts_low and not ends or not fitted)
        if joined:
            current["text"] = join_lines(current["text"], text)
            current["bottom"] = line["bottom"]
        else:
            close()
            current = {"type": "paragraph", "text": text, "size": line["size"], "bold": line["bold"], "top": line["top"], "bottom": line["bottom"], "hang": line["hang"]}
            if bullet:
                current.update(type="list_item", ordered=False, number=None, text=text[bullet.end() :])
            elif numbered:
                current.update(type="list_item", ordered=True, number=int(numbered.group(1)), text=text[numbered.end() :])
            elif lettered:
                current.update(type="list_item", ordered=True, number=ord(lettered.group(1)) - 96, text=text[lettered.end() :])
        previous = line
    close()

    out = []
    for block in blocks:
        block.pop("hang", None)
        block["text"] = clean_text(block["text"])
        if block["type"] != "table" and not block["text"]:
            continue
        if block["type"] == "paragraph":
            block["type"] = kind_of(block["text"])
        out.append(block)
    # "Example 1" on its own line names the paragraph under it; set in bold or in larger letters it is a title.
    merged = []
    for block in out:
        before = merged[-1] if merged else None
        plain = before and before["type"] == "paragraph" and before["bold"] <= block["bold"] and before["size"] <= block["size"] + 0.6
        if plain and EXAMPLE_TITLE.match(before["text"]) and block["type"] == "paragraph" and len(block["text"].split()) > 6:
            before.update(type="example", text=f"{before['text'].rstrip(':. ')}: {block['text']}", bottom=block["bottom"], size=block["size"], bold=False)
            continue
        merged.append(block)
    return merged


def layout(words, tables, boxes, height):
    """Typed blocks in reading order. `tables`: (top, bottom, x0, x1, rows, header); `boxes`: framed text (x0, top, x1, bottom)."""
    items = []
    columns = 1
    if words:
        weights = {}
        for word in words:
            weights[word[4]] = weights.get(word[4], 0) + len(word[6])
        body = max(weights.items(), key=lambda item: (item[1], -item[0]))[0]
        for box in boxes:
            inside = [word for word in words if word[0] >= box[0] - 1 and word[1] <= box[2] + 1 and word[2] >= box[1] - 1 and word[3] <= box[3] + 1]
            if len(inside) < 3:
                continue
            words = [word for word in words if word not in inside]
            framed = blocks_of(rows_of(inside), body, height)
            # A title on a coloured bar is a title, not framed text.
            alone = len(framed) == 1 and (framed[0]["bold"] or framed[0]["size"] > 1.1 * body) and len(framed[0]["text"].split()) <= 12 and not SENTENCE_END.search(framed[0]["text"])
            for block in framed:
                block["framed"] = not alone
                if block["type"] == "paragraph" and not alone:
                    block["type"] = "callout"
            items.append((box[1], box[0], framed))
        groups = reading_order(rows_of(words), body) if words else []
        columns = max(1, sum(1 for group in groups if len(group) >= 4)) if len(groups) > 1 else 1
        order = 0
        placed = []
        for group in groups:
            placed.extend(blocks_of(group, body, height))
    else:
        body, placed = 10, []
    for top, bottom, x0, x1, rows, header in tables:
        items.append((top, x0, [{"type": "table", "rows": rows, "header": header, "text": "", "size": body, "bold": False, "top": top, "bottom": bottom}]))
    # Tables and framed text go where they stand: before the first block that starts below them in reading order.
    for top, _x0, blocks in sorted(items, key=lambda item: (item[0], item[1]), reverse=True):
        index = next((position for position, block in enumerate(placed) if block["top"] >= top), len(placed))
        placed[index:index] = blocks
    out = []
    for block in placed:
        entry = {
            "type": block["type"],
            "text": block["text"],
            "size": round(block["size"], 1),
            "bold": bool(block["bold"]),
            "top": round(block["top"] / height, 3),
            "bottom": round(block["bottom"] / height, 3),
        }
        if block["type"] == "list_item":
            entry.update(ordered=block["ordered"], number=block["number"])
        if block["type"] == "table":
            entry.update(rows=block["rows"], header=block["header"])
        if block.get("framed"):
            entry["framed"] = True
        out.append(entry)
    return out, columns


# ----------------------------------------------------------------------------------------------------------------------
# The text layer of a page


def upright(page, chars):
    """(characters, page width, page height, turned) in the direction they are read, for text typed sideways or upside down."""
    counts = {}
    for char in chars:
        a, b, c, d = char["matrix"][:4]
        # Quarter turns, counted anticlockwise; slightly slanted text counts as the nearest one.
        turn = (0 if a >= 0 else 2) if abs(a) >= abs(b) else (1 if b > 0 else 3)
        counts.setdefault(turn, []).append(char)
    turn = max(counts, key=lambda key: len(counts[key]))
    if turn == 0:
        return counts[0], page.width, page.height, False
    out = []
    for char in counts[turn]:
        x0, x1, top, bottom = char["x0"], char["x1"], char["top"], char["bottom"]
        if turn == 1:
            x0, x1, top, bottom = page.height - bottom, page.height - top, x0, x1
        elif turn == 3:
            x0, x1, top, bottom = top, bottom, page.width - x1, page.width - x0
        else:
            x0, x1, top, bottom = page.width - x1, page.width - x0, page.height - bottom, page.height - top
        out.append({**char, "x0": x0, "x1": x1, "top": top, "bottom": bottom, "size": bottom - top})
    return out, *((page.width, page.height) if turn == 2 else (page.height, page.width)), True


def words_of(chars):
    """Characters into words: a space character, a gap or another line ends a word."""
    out = []
    rows = []
    for order, char in sorted(enumerate(chars), key=lambda item: ((item[1]["top"] + item[1]["bottom"]) / 2, item[1]["x0"])):
        middle = (char["top"] + char["bottom"]) / 2
        size = char["size"] or 1
        if rows and abs(middle - rows[-1][0]) <= 0.35 * min(size, rows[-1][1]):
            rows[-1][2].append((order, char))
        else:
            rows.append((middle, size, [(order, char)]))
    for _middle, _size, members in rows:
        members.sort(key=lambda item: item[1]["x0"])
        current = None
        for order, char in members:
            text = char["text"]
            if text.startswith("(cid:"):
                text = "\ufffd"
            if not text.strip() or text == "\u00a0":
                current = None
                continue
            size = round((char["size"] or 1) * 2) / 2
            bold = bool(re.search(r"bold|black|heavy|semibold|demi", char["fontname"] or "", re.I))
            if current and char["x0"] - current[1] <= WORD_GAP * max(size, 1) and abs(size - current[4]) <= 2:
                # The same character drawn twice on the same spot (imitated bold).
                if current[7] == text and char["x0"] - current[8] < 0.12 * size:
                    current[5] = True
                    continue
                current[6] += text
                current[1] = max(current[1], char["x1"])
                current[2] = min(current[2], char["top"])
                current[3] = max(current[3], char["bottom"])
                current[7], current[8] = text, char["x0"]
            else:
                current = [char["x0"], char["x1"], char["top"], char["bottom"], size, bold, text, text, char["x0"], order]
                out.append(current)
    return [(*word[:7], word[9]) for word in out]


def tables_of(page, turned):
    """Ruled tables as rows of text (with the bottom of their first row), and frames around a single text (callouts)."""
    lines = len(page.lines) + len(page.rects) + len(page.curves)
    if turned or lines < 1 or lines > 3000:
        return [], []
    tables, boxes = [], []
    area = page.width * page.height
    for table in page.find_tables({"snap_tolerance": 4, "intersection_tolerance": 4}):
        x0, top, x1, bottom = table.bbox
        if (x1 - x0) * (bottom - top) > 0.85 * area:
            continue
        rows = [[clean_text(cell or "") for cell in row] for row in table.extract(x_tolerance_ratio=WORD_GAP, y_tolerance=4)]
        rows = [row for row in rows if any(row)]
        # Columns without any text are only drawing.
        keep = [index for index in range(max((len(row) for row in rows), default=0)) if any(index < len(row) and row[index] for row in rows)]
        rows = [[row[index] if index < len(row) else "" for index in keep] for row in rows]
        # One row of several cells is a table that goes on at the top of the next page.
        if rows and len(keep) >= 2:
            tables.append((top, bottom, x0, x1, rows, table.rows[0].bbox[3]))
        elif rows and (bottom - top) < 0.5 * page.height and (x1 - x0) > 60:
            boxes.append((x0, top, x1, bottom))
    if not tables and not boxes:
        for rect in page.rects:
            width, height = rect["x1"] - rect["x0"], rect["bottom"] - rect["top"]
            if width > 0.3 * page.width and 14 < height < 0.4 * page.height and width * height < 0.5 * area:
                boxes.append((rect["x0"], rect["top"], rect["x1"], rect["bottom"]))
        boxes = boxes[:12]
    return tables, boxes


def read_text_layer(page):
    """(result, garbled ratio, needs OCR)."""
    chars = [char for char in page.chars if char["text"]]
    visible = [char for char in chars if char["text"].strip()]
    area = max(1.0, page.width * page.height)
    pictures = sum(max(0, min(image["x1"], page.width) - max(image["x0"], 0)) * max(0, min(image["bottom"], page.height) - max(image["top"], 0)) for image in page.images) / area
    if len(visible) < MIN_TEXT_CHARS:
        # Nothing typed: a picture or drawn shapes may still show text; otherwise the page is blank.
        return None, 0.0, pictures > 0.02 or len(page.curves) > 40
    garbled = garbled_ratio([char["text"] for char in visible], len(visible))
    if garbled > MAX_GARBLED:
        return None, garbled, True
    if len(visible) > MAX_PAGE_CHARS:
        chars = chars[:MAX_PAGE_CHARS]
    read, _width, height, turned = upright(page, chars)
    words = words_of(read)
    if impossible_words([word[6].strip(".,;:()") for word in words]):
        return None, 1.0, True
    # A scan with a typed stamp or page number on top.
    if pictures > 0.6 and len(visible) < 120:
        return None, garbled, True
    tables, boxes = tables_of(page, turned)
    found = []
    for top, bottom, x0, x1, rows, first in tables:
        inside = [word for word in words if word[0] >= x0 - 2 and word[1] <= x1 + 2 and word[2] >= top - 2 and word[3] <= bottom + 2]
        words = [word for word in words if word not in inside]
        # Only the first row set in bold: it names the columns.
        head, rest = [word for word in inside if word[3] <= first + 2], [word for word in inside if word[3] > first + 2]
        found.append((top, bottom, x0, x1, rows, bool(head and rest) and all(word[5] for word in head) and not all(word[5] for word in rest)))
    blocks, columns = layout(words, found, boxes, height)
    return {"blocks": blocks, "columns": columns}, garbled, False


# ----------------------------------------------------------------------------------------------------------------------
# OCR


# What a bullet looks like to the OCR when it stands alone before a capital letter or a digit.
OCR_BULLET = re.compile(r"^(?:[^\w\s\"'(¿¡]|[eo©])$")


def letter_size(text, height):
    """The type size of a word from the height of its ink: "zone" is lower than "label" in the same size."""
    tall = any(char.isupper() or char.isdigit() or char in "bdfhkltáéíóúñ()/!?" for char in text)
    deep = any(char in "gjpqy()," for char in text)
    return height / (0.93 if tall and deep else 0.72 if tall else 0.73 if deep else 0.53)


def tesseract(image, dpi, timeout):
    """(words, mean confidence, marks taken for words, each word's confidence) of a grey image, in points."""
    header = f"P5 {image.width} {image.height} 255\n".encode()
    result = subprocess.run(
        [TESSERACT, "stdin", "stdout", "-l", "spa+eng", "--dpi", str(dpi), "--psm", "3", "-c", "tessedit_create_tsv=1"],
        input=header + image.tobytes(),
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=timeout,
        env={"TESSDATA_PREFIX": TESSDATA, "OMP_THREAD_LIMIT": "1", "LC_ALL": "C.UTF-8"},
        check=True,
    )
    scale = 72 / dpi
    lines = {}
    scores = []
    for row in result.stdout.decode("utf-8", "replace").splitlines()[1:]:
        cells = row.split("\t")
        if len(cells) < 12 or cells[0] != "5":
            continue
        text = clean_text(cells[11])
        confidence = float(cells[10])
        if not text or confidence < 0:
            continue
        letters = sum(1 for char in text if char.isalnum())
        if letters:
            scores.append((confidence, letters))
        if confidence < MIN_WORD_CONFIDENCE and not LONE_BULLET.match(text):
            continue
        x, y, w, h = (int(value) * scale for value in cells[6:10])
        lines.setdefault(tuple(cells[2:5]), []).append((x, x + w, y, y + h, text, confidence))
    sizes = {}
    for key, members in lines.items():
        measured = [letter_size(member[4], member[3] - member[2]) for member in members if sum(char.isalpha() for char in member[4]) >= 2]
        sizes[key] = (statistics.median(measured) if measured else 0, len(members))
    counted = [size for size, count in sizes.values() if size for _ in range(count)]
    body = statistics.median(counted) if counted else 10
    words = []
    for key, members in lines.items():
        size = sizes[key][0] or body
        # Ink varies from line to line; only a clear difference is another type size.
        size = body if 0.8 * body <= size <= 1.2 * body else size
        size = round(size * 2) / 2 or 1
        first = members[0]
        if len(members) > 1 and OCR_BULLET.match(first[4]) and members[1][0] - first[1] > 0.3 * size and (members[1][4][0].isupper() or members[1][4][0].isdigit()):
            members[0] = (*first[:4], "•", first[5])
        # Lines are straight: every word of one gets the line's own position.
        middle = statistics.median((member[2] + member[3]) / 2 for member in members)
        words.extend((x0, x1, middle - size / 2, middle + size / 2, size, False, text, len(words) + index) for index, (x0, x1, _top, _bottom, text, _confidence) in enumerate(members))
    total = sum(letters for _confidence, letters in scores)
    confidence = sum(score * letters for score, letters in scores) / total if total else 0.0
    return words, confidence, len(scores), [member[5] for members in lines.values() for member in members]


def picture_share(image, words, dpi):
    """Of everything printed on the page, the share that is not words: pictures, logos, drawings (0-1)."""
    # Cells of 6 points, each as light or dark as it is on average.
    cell = max(1, round(6 * dpi / 72))
    width, height = max(1, image.width // cell), max(1, image.height // cell)
    cells = image.resize((width, height), resample=4).tobytes()
    tones = [0] * 16
    for value in cells:
        tones[value >> 4] += 1
    paper = tones.index(max(tones))
    ground = sum(value for value in cells if value >> 4 == paper) / tones[paper]
    scale = dpi / 72 / cell
    text = bytearray(width * height)
    for x0, x1, top, bottom, _size, _bold, word, _order in words:
        # A ring or a stroke of a logo is easily read as a single letter.
        if sum(char.isalnum() for char in word) < 2:
            continue
        for y in range(max(0, int(top * scale - 0.5)), min(height, int(bottom * scale + 1.5))):
            for x in range(max(0, int(x0 * scale - 0.5)), min(width, int(x1 * scale + 1.5))):
                text[y * width + x] = 1
    drawn = sum(1 for index, value in enumerate(cells) if not text[index] and abs(value - ground) > 40)
    return drawn / max(1, drawn + sum(text))


def only_labels(blocks, pictures, confidence):
    """Whether the words on a scanned page are names and labels in a picture (logos, a drawing) and not text to read."""
    if any(len(block["text"].split()) >= RUNNING_WORDS or CHAPTER.match(block["text"]) for block in blocks):
        return False
    # The short lines of a slide next to a picture: several of them with words as sentences have them.
    if sum(1 for block in blocks if not block.get("doubtful") and len(re.findall(r"(?<!\S)[a-záéíóúüñ]{3,}(?!\w)", block["text"])) >= 2) >= 3:
        return False
    if pictures < PICTURE_PAGE and any(block["type"] == "list_item" for block in blocks):
        return False
    # Logos in rows and columns look like a small table.
    cells = " ".join(cell for block in blocks if block["type"] == "table" for row in block["rows"] for cell in row).split()
    if cells and (pictures < SOME_PICTURES or len(cells) >= 20):
        return False
    # The short lines of a slide have some of the small words every sentence needs; names have none.
    words = [word.lower() for block in blocks for word in block["text"].split()]
    if pictures < PICTURE_PAGE and sum(1 for word in words if len(word) > 1 and word in COMMON_WORDS) >= 3:
        return False
    # A page with nothing but a clean title on it.
    return pictures > 0.05 or confidence < 80


def doubtful(words, sure):
    """Whether a line may not be a line of text at all: a word that is only guessed, strokes, or words far apart (a row of logos)."""
    for (x0, _x1, top, _bottom, size, _bold, text, _order), score in zip(words, sure):
        if len(text) >= 3 and score < MIN_CONFIDENCE or not re.search(r"\w|^[-–—&/•:+]$", text):
            return True
    for before, after in zip(words, words[1:]):
        if before[2] == after[2] and after[0] - before[1] > 1.5 * after[4] and not re.fullmatch(r"\W|\(?\d+(?:\.\d+)*[.)]?", before[6]):
            return True
    return False


def read_by_ocr(document, number, deadline):
    """The page as a picture, read by Tesseract; a page scanned sideways or upside down is turned."""
    import pypdfium2.raw  # noqa: F401  (the library is loaded only when a page needs it)

    page = document[number - 1]
    width, height = page.get_size()
    scale = min(RENDER_DPI / 72, (MAX_PIXELS / max(1.0, width * height)) ** 0.5)
    dpi = max(70, round(scale * 72))
    bitmap = page.render(scale=scale, grayscale=True)
    image = bitmap.to_pil().convert("L")
    bitmap.close()
    page.close()

    best = None
    for turn in (0, 90, 270, 180):
        turned = image.rotate(turn, expand=True) if turn else image
        try:
            words, confidence, marks, sure = tesseract(turned, dpi, max(0.5, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            if best is None:
                raise
            break
        # Real text needs words; a photograph gives a few specks.
        score = confidence if len(words) >= MIN_OCR_WORDS else 0
        if best is None or score > best[0] + 5:
            best = (score, confidence, words, turned, max(marks, best[4] if best else 0), sure)
        if score >= 80 or (turn == 0 and len(words) < MIN_OCR_WORDS and not looks_like_text(image)):
            break
    _score, confidence, words, turned, marks, sure = best
    if len(words) < MIN_OCR_WORDS and marks < MIN_SCAN_MARKS:
        return {"status": "picture", "confidence": None, "blocks": [], "columns": 1}
    if len(words) < MIN_OCR_WORDS or confidence < MIN_CONFIDENCE:
        return {"status": "low_confidence", "confidence": min(round(confidence), MIN_CONFIDENCE - 1), "blocks": [], "columns": 1}
    page_height = turned.height * 72 / dpi
    blocks, columns = layout(words, [], [], page_height)
    pictures = round(picture_share(turned, words, dpi), 2)
    for block in blocks:
        own = set(block["text"].split())
        inside = [(word, score) for word, score in zip(words, sure) if word[6] in own and block["top"] - 0.005 <= (word[2] + word[3]) / 2 / page_height <= block["bottom"] + 0.005]
        if len(own) < 25 and inside and doubtful(*zip(*inside)):
            block["doubtful"] = True
    if only_labels(blocks, pictures, confidence):
        return {"status": "picture", "confidence": None, "blocks": [], "columns": 1, "pictures": pictures}
    return {"status": "ok", "confidence": round(confidence), "blocks": blocks, "columns": columns, "pictures": pictures}


def looks_like_text(image):
    """Whether a page without upright words is worth turning: some dark marks on a mostly light page."""
    small = image.resize((max(1, image.width // 16), max(1, image.height // 16)))
    values = small.tobytes()
    dark = sum(1 for value in values if value < 200) / len(values)
    return 0.01 < dark < 0.6


# ----------------------------------------------------------------------------------------------------------------------


def emit(entry):
    sys.stdout.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def on_alarm(_signal, _frame):
    raise PageTimeout()


def read_page(plumber, open_rendered, number):
    started = time.monotonic()
    entry = {"type": "page", "page": number, "source": "text", "status": "ok", "confidence": None, "garbled": 0.0, "columns": 1, "blocks": []}
    page = plumber.pages[bisect.bisect_left([item.page_number for item in plumber.pages], number)] if plumber else None
    needs_ocr = page is None
    signal.setitimer(signal.ITIMER_REAL, TEXT_TIMEOUT_S)
    try:
        result, garbled, needs_ocr = read_text_layer(page) if page else (None, 0.0, True)
        entry["garbled"] = round(garbled, 3)
        if result:
            entry.update(result)
        elif not needs_ocr:
            entry.update(source="none", status="blank")
    except PageTimeout:
        entry.update(source="none", status="timeout")
    except MemoryError:
        raise
    except Exception:  # noqa: BLE001  (a damaged page never stops the document; its picture may still be readable)
        needs_ocr = True
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        if page:
            page.close()
    if needs_ocr:
        entry["source"] = "ocr"
        try:
            entry.update(read_by_ocr(open_rendered(), number, started + PAGE_TIMEOUT_S))
        except subprocess.TimeoutExpired:
            entry.update(status="timeout")
        except MemoryError:
            raise
        except Exception:  # noqa: BLE001
            entry.update(status="error")
    entry["ms"] = round((time.monotonic() - started) * 1000)
    return entry


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--first", type=int, default=1)
    parser.add_argument("--last", type=int, default=0)
    parser.add_argument("--budget-ms", type=int, default=12_000)
    parser.add_argument("--memory-mb", type=int, default=0)
    parser.add_argument("--check", action="store_true", help="only check that everything the reader needs is installed")
    arguments = parser.parse_args()
    started = time.monotonic()
    os.nice(5)

    import pdfplumber
    import pypdfium2
    from pdfminer.pdfdocument import PDFDocument, PDFEncryptionError, PDFPasswordIncorrect
    from pdfminer.pdfpage import PDFPage
    from pdfminer.pdfparser import PDFParser

    guards = lock_down(arguments.memory_mb)
    if arguments.check:
        version = subprocess.run([TESSERACT, "--version"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=True, env={}).stdout.decode().split("\n")[0]
        languages = sorted(name.split(".")[0] for name in os.listdir(TESSDATA) if name.endswith(".traineddata"))
        emit({"type": "check", "version": OUTPUT_VERSION, "pdfplumber": pdfplumber.__version__, "pypdfium2": str(pypdfium2.version.PYPDFIUM_INFO), "tesseract": version, "languages": languages, "guards": guards})
        return 0 if {"eng", "spa"} <= set(languages) else 1

    signal.signal(signal.SIGALRM, on_alarm)
    data = sys.stdin.buffer.read()
    rendered = None

    def open_rendered():
        nonlocal rendered
        rendered = rendered or pypdfium2.PdfDocument(data)
        return rendered

    plumber = None
    try:
        count = sum(1 for _page in PDFPage.create_pages(PDFDocument(PDFParser(io.BytesIO(data)))))
        if count:
            wanted = list(range(max(1, arguments.first), min(arguments.last or count, count) + 1))
            plumber = pdfplumber.open(io.BytesIO(data), pages=wanted or [1])
    except (PDFPasswordIncorrect, PDFEncryptionError):
        emit({"type": "refused", "reason": "encrypted"})
        return 0
    except MemoryError:
        raise
    except Exception:  # noqa: BLE001  (a damaged file one library cannot read may still open in the other)
        count = 0
    if not plumber:
        try:
            count = len(open_rendered())
        except MemoryError:
            raise
        except Exception:  # noqa: BLE001
            count = 0
        if not count:
            emit({"type": "refused", "reason": "malformed"})
            return 0
        wanted = list(range(max(1, arguments.first), min(arguments.last or count, count) + 1))
    emit({"type": "document", "version": OUTPUT_VERSION, "pageCount": count, "guards": guards})
    slowest = 0.0
    for number in wanted:
        used = time.monotonic() - started
        # Another page starts only while one like the slowest so far still fits.
        if number > wanted[0] and (used + slowest) * 1000 > arguments.budget_ms:
            break
        entry = read_page(plumber, open_rendered, number)
        slowest = max(slowest, entry["ms"] / 1000)
        emit(entry)
    emit({"type": "end", "ms": round((time.monotonic() - started) * 1000)})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except MemoryError:
        sys.exit(77)
