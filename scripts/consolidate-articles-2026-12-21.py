"""One-off migration (2026-12-21): retire seven articles with zero search
impressions and point every reference at their replacement.
Run from the repo root:  python -I scripts/consolidate-articles-2026-12-21.py
Idempotent: a second run changes nothing."""
import glob, os, re, subprocess

VRAM = '/articles/how-much-vram-do-you-need-for-local-llm-2026/'
REDIR = {
    'best-gpu-for-local-llm-2026': VRAM,
    'best-laptop-for-local-ai-2026': VRAM,
    'run-local-llm-on-8gb-vram-2026-reality-check': VRAM,
    'test-pc-stable-diffusion-xl-15-seconds': '/gpu-test/',
    'can-my-pc-run-it-15-second-test-2026': '/',
    'how-many-cpu-cores-do-you-need-2026': '/cpu-test/',
    'userbenchmark-banned-honest-alternatives-2026': '/articles/userbenchmark-alternatives-2026/',
}
OLD = '|'.join(map(re.escape, REDIR))
changed = []

def write(p, s, orig):
    if s != orig:
        open(p, 'w', encoding='utf-8', newline='').write(s)
        changed.append(p)

# 1. Articles that stay: drop related-article cards to retired slugs, retarget body links.
for p in glob.glob('src/pages/articles/*.astro'):
    slug = os.path.basename(p)[:-6]
    if slug in REDIR:
        continue
    s = orig = open(p, encoding='utf-8', newline='').read()
    s = re.sub(r"[ \t]*\{\s*slug:\s*'(?:%s)'[^}]*\},?[ \t]*\r?\n" % OLD, '', s)
    if slug == 'index':
        s = re.sub(r"\n  \{\r?\n    slug: '(?:%s)',.*?\n  \},?" % OLD, '', s, flags=re.S)
    s = re.sub(r'(?:https://9bench\.com)?/articles/(%s)/?(?=["\'#)\s])' % OLD,
               lambda m: REDIR[m.group(1)], s)
    write(p, s, orig)

# 2. OG titles, sitemap, llms-full.
p = 'functions/og.ts'; s = orig = open(p, encoding='utf-8', newline='').read()
s = re.sub(r"[ \t]*'(?:%s)':[^\n]*\n" % OLD, '', s); write(p, s, orig)
p = 'src/pages/sitemap.xml.ts'; s = orig = open(p, encoding='utf-8', newline='').read()
s = re.sub(r"[ \t]*\{ loc: `\$\{SITE\}/articles/(?:%s)/`[^\n]*\n" % OLD, '', s); write(p, s, orig)
p = 'public/llms-full.txt'; s = orig = open(p, encoding='utf-8', newline='').read()
s = re.sub(r"### [^\n]*\nURL: https://9bench\.com/articles/(?:%s)/\n[^\n]*\n\n" % OLD, '', s); write(p, s, orig)

# 3. 301s, both slash forms.
p = 'public/_redirects'; s = orig = open(p, encoding='utf-8', newline='').read()
for old, new in REDIR.items():
    for src in (f'/articles/{old}', f'/articles/{old}/'):
        if f'\n{src} ' not in '\n' + s:
            s = s.rstrip('\n') + f'\n{src} {new} 301\n'
write(p, s, orig)

# 4. Remove the retired pages (git-tracked, recoverable).
for old in REDIR:
    f = f'src/pages/articles/{old}.astro'
    if os.path.exists(f):
        subprocess.run(['git', 'rm', '-q', f], check=True)
        changed.append(f + ' (removed)')

print('\n'.join(changed) or 'nothing to change')
