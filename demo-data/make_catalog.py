"""Builds catalog.json from the rendered site, so the catalog always describes the app as built.
Usage: python3 make_catalog.py http://localhost:8000/   (needs playwright). Pendo is blocked while it runs."""
import json, sys
from playwright.sync_api import sync_playwright
ROOT = sys.argv[1]
C = '/case/KITE-27'
B = '/treatment-planning-demo#!'
PAGES = [("Worklist - Case List", '/worklist', '/worklist'), ("Case - Overview", C, '/case/{case}'), ("Prior Dose - Setup", C+'/prior-dose', '/case/{case}/prior-dose'),
         ("Prior Dose - Results", C+'/prior-dose/results', '/case/{case}/prior-dose/results'), ("Compare Plans - Comparison", C+'/compare', '/case/{case}/compare'),
         ("Approval - Review", C+'/approval', '/case/{case}/approval'), ("Help - Help and Releases", '/help', '/help')]
AREA = {'worklist': 'Worklist', 'overview': 'Case Overview', 'prior-dose': 'Prior Dose', 'results': 'Prior Dose Results', 'compare': 'Compare Plans', 'approval': 'Approval', 'help': 'Help'}
NAMES = {'nav-worklist': 'Worklist', 'nav-help': 'Help and Releases', 'persona-select': 'Demo Persona Switcher', 'case-open': 'Open Case', 'search-case': 'Find a Case', 'filter-status': 'Status Filter',
 'btn-my-cases': 'Assigned to Me', 'btn-refresh-worklist': 'Refresh', 'select-template': 'Plan Template', 'chk-images-reviewed': 'Images Reviewed', 'btn-continue-case': 'Continue to Prior Dose',
 'tab-overview': 'Overview Tab', 'tab-prior-dose': 'Prior Dose Tab', 'tab-compare': 'Compare Plans Tab', 'tab-approval': 'Approval Tab', 'select-alignment': 'Alignment Method', 'select-detail': 'Calculation Detail',
 'btn-advanced-settings': 'More Settings', 'chk-include-prior': 'Include Prior Course', 'btn-manual-alignment': 'Manual Alignment (Legacy)', 'range-shift': 'Manual Alignment Shift', 'btn-apply-alignment': 'Apply Manual Alignment',
 'btn-run-check': 'Run Check', 'btn-accept-results': 'Accept Results', 'btn-back-to-setup': 'Back to Setup', 'btn-export-summary': 'Export Summary', 'btn-choose-plan-a': 'Choose Plan A', 'btn-choose-plan-b': 'Choose Plan B',
 'select-choice-reason': 'Reason for Choice', 'btn-save-choice': 'Save Choice', 'btn-open-checklist': 'Review Checklist', 'chk-prior-reviewed': 'Prior Dose Reviewed', 'chk-plan-reviewed': 'Plan Reviewed',
 'btn-approve-plan': 'Approve Plan', 'btn-return-plan': 'Return to Planning', 'btn-reset-demo': 'Reset Demo Data', 'help-prior-dose': 'Article: Incomplete Results', 'help-compare': 'Article: Saving a Choice', 'help-approval': 'Article: Approving a Plan'}
JS = """() => [...document.querySelectorAll('[data-pendo-id]')].map(e => { const cls=n=>[...n.classList].filter(c=>!['on','sel'].includes(c)); const up=[]; for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement) up.push({tag:p.tagName.toLowerCase(),id:p.id,classes:cls(p)});
 const attrs={}; for(const k of ['name','title','href']) if(e.getAttribute(k)&&!(k==='href'&&/case/.test(e.getAttribute(k)))) attrs[k]=e.getAttribute(k);
 return {pid:e.dataset.pendoId, view:(e.closest('.view')||{dataset:{}}).dataset.view||null, tag:e.tagName.toLowerCase(), id:e.id, classes:cls(e), text:['select','input'].includes(e.tagName.toLowerCase())?'':e.textContent.trim(), attrs, ancestors:up}; })"""
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome'); g = b.new_page(); g.route('**/*pendo.io/**', lambda r: r.abort())
    g.goto(ROOT + '#/worklist'); raw = g.evaluate(JS); g.goto(ROOT + '#' + C); g.wait_for_selector('#view-overview.on'); raw += g.evaluate(JS); b.close()
seen, els = set(), []
for e in raw:
    k = e.pop('pid'); view = e.pop('view')
    if k in seen: continue
    seen.add(k)
    page = next((x[2] for x in PAGES if x[1] == {'worklist':'/worklist','help':'/help','overview':C,'results':C+'/prior-dose/results'}.get(view, f'{C}/{view}')), None)
    area = AREA.get(view) or ('Case Tabs' if k.startswith('tab-') else 'Header')
    e = {kk: v for kk, v in e.items() if v}
    els.append({'key': k, 'name': f'{area} - {NAMES[k]}', 'page': B + page if view else '*', **e, 'pendoId': k, **({'repeated': True} if k == 'case-open' else {})})
json.dump({'appBaseUrl': 'http://brianrochebalboa.github.io', 'customAttribute': 'data-pendo-id', 'pages': [{'name': n, 'path': B + t} for n, _, t in PAGES], 'elements': els,
           'trackEvents': [{'name': 'prior_dose_run', 'props': ['case_id', 'run_number', 'result']}]}, open('catalog.json', 'w'), indent=1)
print(len(els), 'elements')
