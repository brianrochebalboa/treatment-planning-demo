"""Writes story.json. All hospitals, people and cases are invented. LAUNCH can move until it arrives. No guide effect is simulated until GUIDE_PUBLISHED is True."""
import json
START, DAYS, LAUNCH, SEND_ENABLED = '2026-12-21', 32, '2026-12-30', True  # last day 2027-01-21
QUIET_DAYS = ['2026-12-24', '2026-12-25', '2027-01-01']
GUIDE_PUBLISHED = False  # set True once the guide is live in Pendo. Until then no guide views or guide effect are simulated.
GUIDE = {'guideId': 'pq05fVetm4nx9iTPwuswPQIpK00', 'stepIds': ['P6ZlnGUjklM2qo__e95DZtLXbII']} if GUIDE_PUBLISHED else {'guideId': '', 'stepIds': []}
B = '/treatment-planning-demo#!'; W = B+'/worklist'; O = B+'/case/{case}'; P = O+'/prior-dose'; R = P+'/results'; CMP = O+'/compare'; A = O+'/approval'; HELP = B+'/help'
ENV = {'demo_environment': 'treatment-planning-demo'}
def acct(i, name, t, region, rel, seats, share, rate): return {'id': 'tp-acct-'+i, 'name': name, 'share': share, 'visitRate': rate, 'metadata': {'hospital_type': t, 'region': region, 'release_version': rel, 'seats_licensed': seats, **ENV}}
accounts = [acct('brindlemoor', 'Brindlemoor University Hospital', 'Academic', 'Northeast', '3.2', 60, .30, .8), acct('quillhaven', 'Quillhaven Cancer Center', 'Cancer center', 'West', '3.2', 45, .22, .75),
 acct('osterpoint', 'Oster Point Regional', 'Regional', 'Southeast', '3.1', 30, .16, .65), acct('fennick', 'Fennick Lake Health', 'Community', 'Midwest', '3.1', 18, .10, .7),
 acct('marrowgate', 'Marrowgate Medical Center', 'Regional', 'South', '3.0', 18, .10, .7), acct('tamsin', 'Tamsin Valley Hospital', 'Community', 'West', '3.0', 22, .12, .5)]
D, PH, ON = 'Dosimetrist', 'Physicist', 'Oncologist'
L = lambda x, **k: {'load': x, **k}
C = lambda x, **k: {'click': x, **k}
T = lambda x, **k: {'type': x, **k}
wt = lambda a, b: {'wait': [a, b]}
run = lambda res: {'track': 'prior_dose_run', 'props': {'case_id': '{case}', 'run_number': '{run}', 'result': res}}
OPEN = [L(W), wt(5, 25), C('case-open'), L(O), wt(4, 15)]
stuck = lambda on, ch, give: {'stuck': {'on': on, 'chance': ch, 'giveUp': give}}
journeys = [
 {'id': 'PRIOR_DOSE_CHECK', 'roles': [D, PH], 'weight': 4, 'guide': 'prior-dose-tip', 'steps': OPEN+[C('tab-prior-dose'), L(P), {'guide': 0}, {'loop': {
   'runs': {'guided': [.64, .25, .08, .03], 'unguided': [.08, .18, .27, .24, .14, .09]}, 'giveUp': {'guided': .03, 'unguided': .18},
   'again': [T('select-detail', p=.3), T('select-alignment', p=.25), wt(5, 20), C('btn-run-check'), L(R), run('Incomplete'), wt(4, 15), C('btn-accept-results', p=.25), C('btn-back-to-setup'), L(P)],
   'done': [wt(3, 12), C('btn-advanced-settings'), C('chk-include-prior'), C('btn-run-check'), L(R), run('Complete'), wt(8, 30), C('btn-export-summary', p=.15), C('btn-accept-results'), L(CMP)]}}]},
 {'id': 'PREPARE_CASE', 'roles': [D], 'weight': 2, 'steps': OPEN+[stuck('btn-continue-case', .35, .25), T('select-template'), C('chk-images-reviewed', p=.8), C('btn-continue-case'), L(P)]},
 {'id': 'COMPARE_PLANS', 'roles': [D, ON], 'weight': 2, 'steps': OPEN+[C('tab-compare'), L(CMP), wt(15, 50), C('btn-choose-plan-a', p=.55), C('btn-choose-plan-b', p=.5), stuck('btn-save-choice', .3, .2), T('select-choice-reason'), C('btn-save-choice'), L(A)]},
 {'id': 'APPROVE_PLAN', 'roles': [ON], 'weight': 4, 'steps': OPEN+[C('tab-approval'), L(A), wt(10, 40), stuck('btn-approve-plan', .4, .25), C('btn-open-checklist'), C('chk-prior-reviewed'), C('chk-plan-reviewed'), C('btn-approve-plan')]},
 {'id': 'MANUAL_ALIGNMENT', 'roles': [PH], 'accounts': ['tp-acct-fennick', 'tp-acct-marrowgate'], 'weight': 12, 'steps': OPEN+[C('tab-prior-dose'), L(P), wt(5, 15), C('btn-manual-alignment'), T('range-shift'), wt(10, 40), C('btn-apply-alignment'), C('nav-worklist'), L(W)]},
 {'id': 'WORKLIST_REVIEW', 'roles': [D, PH, ON], 'weight': 2, 'steps': [L(W), wt(10, 40), T('filter-status', p=.5), T('search-case', p=.35), C('btn-my-cases', p=.4), C('btn-refresh-worklist', p=.3), wt(5, 20), C('nav-help', p=.12)]},
]
words = 'KITE MAPLE PEBBLE LANTERN CEDAR COMET WILLOW ANCHOR MEADOW COPPER SPARROW THIMBLE PUMPKIN TEAPOT VELVET CANOE BISCUIT MARBLE FALCON GINGER LADDER MITTEN NUTMEG ORCHID PADDLE QUARTZ RIBBON SADDLE TULIP UMBRELLA VIOLET WALNUT YARROW ZEPHYR ACORN BUTTON CLOVER DOMINO EMBER FIDDLE GOBLET HAMMOCK IVORY JIGSAW KETTLE LOCKET MUFFIN NAPKIN OTTER PARSNIP QUILL RADISH SEQUIN TROWEL URCHIN VIOLIN WAFFLE YOGURT ZIPPER ALMOND BADGER CARROT DAHLIA EASEL FERRY GAZEBO HELMET ICICLE JASMINE KAYAK LEMON MAGNET NOODLE OLIVE PILLOW QUIVER RAFT SPOON TRUMPET UKULELE VASE WAGON YOYO ZINNIA APRON BUCKET CACTUS DRUM EAGLE FEATHER GUITAR HAZEL IGLOO JACKET KOALA LILAC MOSAIC NICKEL ONYX PRETZEL ROCKET STAPLER TURNIP VALLEY WHISTLE CRAYON DOORBELL PINECONE SAILBOAT SNOWMAN TOASTER'.split()
json.dump({'story': 'planharbor-demo', 'subscriptionId': 'demo', 'appId': 'demo', 'sendEnabled': SEND_ENABLED, 'quietDays': QUIET_DAYS, 'seed': 'tp-1', 'start': START, 'days': DAYS,
 'population': {'size': 120, 'idPrefix': 'tp-', 'holdoutPct': .2, 'visitsPerDay': [1, 3], 'accounts': accounts, 'roles': [{'role': D, 'share': .45, 'metadata': ENV}, {'role': PH, 'share': .30, 'metadata': ENV}, {'role': ON, 'share': .25, 'metadata': ENV}]},
 'visitorMix': {'experience_level': {'New': .25, 'Experienced': .75}}, 'caseWords': words, 'guides': {'launch': LAUNCH, 'releases': ['3.1', '3.2'], 'items': {'prior-dose-tip': GUIDE}},
 'trackEvents': ['prior_dose_run'], 'pace': {'guided': .8, 'unguided': 1.2}, 'keepGapsSeconds': 20, 'journeys': journeys}, open('story.json', 'w'), indent=1)
