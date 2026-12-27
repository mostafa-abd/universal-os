"""What the programs say about themselves has the names of Universal OS: names.py PROGRAM FOLDER

The makers' name stays where it is about them: in the licences, the thanks and "Based on". It also stays
where it is a name of a file, a theme or a part of the program.
"""
import pathlib
import re
import sys

NAMES = {
    'wordcraft': ('WordCraft', 'Documents', 'برنامج المستندات'),
    'gridcraft': ('GridCraft', 'Tables', 'برنامج الجداول'),
    'deckcraft': ('DeckCraft', 'Slides', 'برنامج العروض'),
    'pdfcraft': ('PdfCraft', 'PDF', 'برنامج PDF'),
}
program, folder = sys.argv[1], pathlib.Path(sys.argv[2])
theirs, ours, arabic = NAMES[program]
# "DeckCraft can't open it", "opens in DeckCraft." and "About DeckCraft", in the texts and in what looks them up.
says = re.compile(
    rf"""(?<!Based on )(?<!the )\b{theirs}(?= (?!by the|by Art|contributors|authors|project|team|source|crate|repo)[a-z])"""
    rf"""|(?:(?<=\bin )|(?<=\bto )){theirs}(?=[.,;:!?…"])|(?<=\bAbout ){theirs}\b(?! Nightly)|(?<=\bwith ){theirs}(?=[.,;:!?…"])"""
    rf"""|(?<=tl!\("){theirs}(?="\))|(?<= — ){theirs}(?=")|(?:(?<=\bnot )|(?<=\brestart )){theirs}(?=\.)|(?<=About\\n){theirs}(?=")"""
)
of = re.compile(rf"\b{theirs}'s\b")


def ours_in(text):
    text, one = says.subn(ours, text)
    text, two = of.subn("the program's", text)
    return text, one + two


found, before = 0, False
for file in [*folder.glob('crates/**/*.rs'), *folder.glob('apps/**/*.rs')]:
    if 'target' in file.parts:
        continue
    text = file.read_text(encoding='utf-8')
    new, count = ours_in(text)
    before = before or f'About {ours}' in text
    if count:
        file.write_bytes(new.encode())
        found += count
# The English text is the key of a translation, so both change together.
for file in folder.glob(f'craft-i18n/locales/*/{program}.tsv'):
    name = arabic if file.parent.name.startswith('ar') else ours
    rows = []
    for row in file.read_text(encoding='utf-8').split('\n'):
        # A context, the English text and the translation.
        context, *texts = row.split('\t')
        if len(texts) > 1:
            texts[0], count = ours_in(texts[0])
            if count:
                # In Arabic, a short word before a name is one word with it.
                texts[1:] = [text.replace(theirs, name).replace('بـ بر', 'ببر').replace('لـ بر', 'لبر') for text in texts[1:]]
                row = '\t'.join([context, *texts])
        rows.append(row)
    file.write_bytes('\n'.join(rows).encode())
print(f'  {found} times {ours} instead of {theirs}')
if not found and not before:
    sys.exit('names.py found nothing to change')
