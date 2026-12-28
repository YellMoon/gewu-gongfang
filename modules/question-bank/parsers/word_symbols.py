"""Interpret legacy font-encoded glyphs only in runs that select that font."""

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_letters = dict(zip("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
                    "αβχδεφγηιϕκλμνοπθρστυϖωξψζΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ"))
_symbols = {**_letters, " ": " ", "_": "_", "(": "(", ")": ")", "¢": "′",
            "Þ": "⇒", "×": "⋅", "´": "×", "¸": "÷", "£": "≤",
            "³": "≥", "¹": "≠", "»": "≈", "¥": "∞", "Û": "⇔", "®": "→",
            "å": "∑", "Ö": "√", "ò": "∫", "µ": "∝", "±": "±", "°": "°"}
# Word stores the same glyph as an ANSI byte or as U+F000 + byte.
SYMBOL_FONT_MAP = str.maketrans({**_symbols, **{chr(0xf000 + ord(k)): v for k, v in _symbols.items()}})


def run_text(text, fonts):
    if fonts is None or not text:
        return text
    ascii_font = fonts.get(W + "ascii", "").casefold()
    ansi_font = fonts.get(W + "hAnsi", "").casefold()
    low = ascii_font or ansi_font
    high = ansi_font or ascii_font
    if low == high == "symbol":
        return text.translate(SYMBOL_FONT_MAP)
    if "symbol" not in (low, high):
        return text
    return "".join(ch.translate(SYMBOL_FONT_MAP)
                   if (low if ord(ch) < 128 else high) == "symbol" else ch for ch in text)


def explicit_symbol(node):
    value = node.get(W + "char", "")
    try:
        char = chr(int(value, 16))
    except (ValueError, OverflowError):
        return "�"
    if node.get(W + "font", "").casefold() == "symbol":
        return char.translate(SYMBOL_FONT_MAP)
    return char
