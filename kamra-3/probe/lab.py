"""Synthetic test only. No Frappe installation, network, devices or credentials."""
from __future__ import annotations
import ast
import builtins
import copy
import hashlib
import json
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

HERE = Path(__file__).resolve().parent
PIN = json.loads((HERE / 'pins.json').read_text('utf8'))
NAMES = {
    'sop': {'evaluate_checkin_step'},
    'checkin': {'_keys', 'evaluate', 'hard_missing', 'soft_pending', 'assert_ready', '_res', '_open',
                '_flow_payload', 'checkin_flow', 'issue_keys', 'after_check_in', '_call_adapter'},
    'api': {'reservation_detail', '_checkin_backfill', 'check_in'},
}
def checked(root, name, digests=None):
    data = (root / name).read_bytes()
    digest = hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()
    if digests and name in digests:
        if hashlib.sha256(data).hexdigest()!=digests[name]:
            raise RuntimeError('Unexpected modified source: '+name)
    elif [digest, len(data)] != PIN['files'][name]:
        raise RuntimeError('Unexpected source version: ' + name)
    return data.decode('utf8')

def review(root, digests=None):
    if not __debug__:
        raise RuntimeError('This probe requires Python assertions')
    for path in PIN['files']:
        checked(root, path, digests)
    modules, constants = {}, {}
    for name, functions in NAMES.items():
        fname = f'kamra/{name}.py'
        if digests and name == 'checkin':
            functions=functions | {'uses_tongxin','_tongxin_hold'}
        tree = ast.parse(checked(root, fname, digests))
        if name == 'sop':
            for f in tree.body:
                if isinstance(f, ast.Assign) and isinstance(f.targets[0], ast.Name):
                    k = f.targets[0].id
                    if k in {'CHECKIN_ALWAYS_REQUIRED', 'CHECKIN_DEFAULT_STEPS'}:
                        constants[k] = ast.literal_eval(f.value)
        body = [f for f in tree.body if isinstance(f, ast.FunctionDef) and f.name in functions]
        assert {f.name for f in body} == functions
        for f in body:
            # Test only these function bodies. No upstream module init, RPC or decorator runs.
            f.decorator_list = []
        modules[name] = compile(ast.Module(body=body, type_ignores=[]), fname, 'exec')
    return modules, constants

class Stay(NS):
    def get(self, k):
        return getattr(self, k, None)
    def stay_night_rows(self):
        return []
    def save(self, **kw):
        assert self.status == 'Checked In'
        self.saves += 1

class Lab:
    def __init__(self, reviewed, kind, *, backfill=False, adapter=None):
        code, const = reviewed
        self.kind, self.backfill = kind, backfill
        self.time = datetime(2026, 12, 28, 15, 0)
        self.records, self.actions, self.calls, self.errors = {}, [], [], []
        self.res = Stay(name='SYN-R', property='SYN-P', status='Confirmed', room='SYN-ROOM',
                        room_type='SYN-TYPE', guest_name='SYNTHETIC', guest=None, saves=0,
                        check_in_date='2026-12-28', check_out_date='2026-12-29', nights=1,
                        adults=1, children=0, source='Desk', channel=None, booking_type='Individual',
                        booked_by_name=None, meal_plan=None, rate_plan=None, special_requests=None,
                        eta=None, precheckin_status=None, amount_after_tax=0, advance_paid=0,
                        company=None, travel_agent=None)
        for key in ['guest_ids','billing_check','registration_card','room_charges']:
            if not (backfill and key == 'billing_check'):
                self.records[key] = {'state':'done'}
        def expect(name):
            assert name == 'SYN-P'
        def load(doctype, name):
            assert (doctype, name) == ('Reservation', 'SYN-R')
            return self.res
        def lookup(doctype, name, field, **kw):
            if doctype == 'Folio':
                assert name == {'reservation':'SYN-R','folio_type':'Guest'}
                return None
            return {('Room','SYN-ROOM','room_number'):'101',
                    ('Room Type','SYN-TYPE','room_type_name'):'Test',
                    ('Property','SYN-P','id_retention'):'Verify & Discard'}[doctype,name,field]
        def update(doctype, name, values, **kw):
            assert set(values) == {'key_count','key_cards','keys_issued_by','keys_issued_at'}
            assert kw == {'update_modified':False} and values['key_cards'] is None
            vars(load(doctype,name)).update(values)
        def record(r, key, state, **kw):
            assert r is self.res and key == 'keys'
            self.records[key] = {'state':state, 'by':'SYN-DESK'}
        def fail(msg, **kw):
            raise ValueError(msg)
        def issue(req):
            assert (req.property, req.reservation, req.room, req.room_number) == ('SYN-P','SYN-R','SYN-ROOM','101')
            self.calls.append(dict(start=req.valid_from, end=req.valid_to, count=req.key_count))
            if adapter is not None:
                return adapter.issue_key(req)
            if self.kind == 'timeout':
                raise TimeoutError('synthetic')
            ok = self.kind == 'accepted'
            msg = {'accepted':'Accepted only', 'denied':'Not issued', 'unknown':'Outcome unknown',
                   'empty':'', 'manual':'Manual'}.get(self.kind)
            assert msg is not None
            return NS(adapter=self.adapter.key, ok=ok, message=msg, manual=False, key_ids=[])
        self.selected='manual' if kind=='manual' else 'tongxin'
        self.adapter = NS(key=adapter.key if adapter else ('manual' if kind == 'manual' else 'tongxin'),
                          label='Synthetic', issue_key=issue)
        null = lambda *a, **kw:None
        frappe = NS(parse_json=json.loads,session=NS(user='SYN-DESK'), flags=NS(kamra_checkin_steps_off=False),
                    get_doc=load, db=NS(get_value=lookup, set_value=update), throw=fail,
                    log_error=lambda **kw:self.errors.append('adapter-exception'))
        mods = {
            'kamra.ledger':NS(cent_tol=lambda v,d:v),'kamra.sop':NS(**const), 'kamra.crs':NS(assert_property_access=expect),
            'kamra.settings':NS(get_setting=lambda p,k,*a:{
                ('SYN-P','checkout_time'):'11:00',('SYN-P','door_lock_adapter'):self.selected}[p,k]),
            'kamra.door_lock':NS(get_adapter=lambda p:{'SYN-P':self.adapter}[p],KeyRequest=NS),
            'kamra.savings':NS(log_action=lambda action,*a,**kw:self.actions.append(action)),
            'kamra.localization':NS(default_nationality=null, front_desk_vocabulary=lambda p:{},
                home_country_iso3=null, is_foreign_national=lambda *a:False, pack_for=null),
            'kamra.business_date':NS(get_business_date=lambda p:'2026-12-28'),
            'kamra.kamra.doctype.reservation.reservation':NS(uses_member_rooms=lambda *a:False),
        }
        safe = {k:getattr(builtins,k) for k in ('bool','int','list','dict','str','float','Exception')}
        safe['__import__'] = lambda name,*a,**kw:mods[name]
        def context(r, override=None):
            assert r is self.res and override is None
            return {'_guest':None, 'money_digits':2, 'records':copy.deepcopy(self.records), 'keys':ns['_keys'](r),
                    'room':{'room_number':'101','room':r.room,'room_type_name':'Test'},
                    'billing':{'payer':'Guest','options':['Guest'],'billing_rules':[],'balance_due':0},
                    'room_charges':{'recommend_block':False}, 'ids':{'ok':True,'occupants':[]},
                    'grc':{'signed':True},'deposit':{'satisfied':True,'security':{'held':0}},
                    'stay_info':{'configured':False}}
        ns = dict(__builtins__=safe, _=lambda s:s, cint=lambda x:int(x or 0), flt=lambda x:float(x or 0),
                  now_datetime=lambda:self.time, frappe=frappe, getdate=str,
                  record_step=record, build_context=context, checkin_steps=lambda p:const['CHECKIN_DEFAULT_STEPS'],
                  _sends_precheckin_link=lambda:False, _hold_seconds_left=null, _deposit_state=null,
                  _security_deposit_state=null, _reverse_check_in_blocker=lambda r:'not exercised',
                  hhmm=null, early_arrival_to=null, audit_block=null, assert_audit_closed=null,
                  _stay_balance=lambda n:dict(total=0,due=0,paid=0,source='none'), _till=null, REQUEST_PRESETS={})
        for key, obj in code.items():
            exec(obj,ns)
            sub = mods.setdefault('kamra.'+key,NS())
            if key=='checkin' and 'uses_tongxin' in ns:
                sub.uses_tongxin=ns['uses_tongxin']
            for name in NAMES[key] | ({'early_arrival_to','assert_audit_closed'} if key=='checkin' else set()):
                setattr(sub, name, ns[name])
        self.ns = ns

    def invoke(self, method, *args):
        return copy.deepcopy(self.ns[method](self.res.name, *args))

    def read(self, method):
        n = self.snapshot()
        out = self.invoke(method)
        assert self.snapshot() == n, 'unexpected effect from '+method
        return out

    def snapshot(self):
        return dict(saves=self.res.saves, callbacks=len(self.calls), log=self.actions[:], records=copy.deepcopy(self.records))
