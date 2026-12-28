"""Run deterministic isolated tests. Does not import Kamra or load any network, vendor or hardware client."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import subprocess
import sys
import threading

from simulation import FirstCard, additional_review

HERE = Path(__file__).resolve().parent
DATA = json.loads((HERE / "sample.json").read_text("utf8"))
STAY, PROOF, OBS, RESP = DATA["stay"],DATA["proof"],DATA["readback"],DATA["results"]
OP = PROOF["operation"]
NOW = "2026-12-28T15:00:30+08:00"


def ready(log):
    assert log.observe(STAY,"first",request_hint="UI-1")==("prepared",OP)
    assert log.step(OP,"reserve",STAY,PROOF,NOW)
    assert log.step(OP,"read",STAY,PROOF,NOW)


def attempt(log):
    ready(log)
    assert log.step(OP,"claim",STAY,PROOF,NOW)


def verify(out):
    if not __debug__:
        raise RuntimeError("Run with Python assertions enabled")
    out.mkdir(parents=True)
    summary=[]
    def run_case(name,fn):
        path=out/(name+".sqlite")
        fn(path)
        with closing(FirstCard(path)) as state:
            counts=state.counts()
            assert counts.get("claim",0)<=1, name
            summary.append({"case":name,"claims":counts.get("claim",0),"events":state.trace()})

    def replay(path):
        with closing(FirstCard(path)) as db:
            assert db.observe(STAY,"register")==("no_operation",None)
            assert db.observe(STAY,"reopen")==("no_operation",None)
            attempt(db)
            assert db.result(OP,RESP["accepted"],authoritative=True)=="pending"
            assert db.readback(OP,STAY,PROOF,OBS,NOW,authoritative=True)=="blocked"
        with closing(FirstCard(path)) as db:
            before=db.trace()
            assert db.observe(STAY,"reopen")==("pending",OP)
            assert db.trace()==before
            for hint in ("UI-1","UI-2"):
                assert db.observe(STAY,"first",request_hint=hint)==("pending",OP)
            assert db.observe(STAY,"register")==("pending",OP)
            assert not db.step(OP,"claim",STAY,PROOF,NOW)
            assert db.result(OP,RESP["unknown"],authoritative=True)=="pending"
            assert db.result(OP,RESP["written"],authoritative=True)=="written"
            assert db.readback(OP,STAY,PROOF,OBS,NOW,authoritative=True)=="verified"
            assert db.observe(STAY,"first")==("verified",OP)
            assert db.result(OP,RESP["accepted"],authoritative=True)=="blocked"
            assert db.observe(STAY,"register")==("verified",OP)
            assert db.observe(STAY,"first",count=2)==("separate_approval_required",None)
            for kind in ("additional","replacement"):
                assert db.observe(STAY,kind)==("separate_approval_required",None)
            assert db.counts()["claim"]==1 and db.counts()["first"]==1
    run_case("replay-register-add",replay)

    def race(path):
        size=8
        with closing(FirstCard(path)) as db:ready(db)
        barrier=threading.Barrier(size)
        def worker(i):
            with closing(FirstCard(path)) as db:
                assert db.observe(STAY,"first",request_hint=str(i))[1]==OP
                barrier.wait(timeout=12)
                return db.step(OP,"claim",STAY,PROOF,NOW)
        with ThreadPoolExecutor(max_workers=size) as pool:
            assert sum(pool.map(worker,range(size)))==1
    run_case("eight-claimants",race)

    def race_creation(path):
        size=8
        with closing(FirstCard(path)):pass
        barrier=threading.Barrier(size)
        def worker(i):
            with closing(FirstCard(path)) as db:
                barrier.wait(timeout=12)
                return db.observe(STAY,"first",request_hint="UI-"+str(i))
        with ThreadPoolExecutor(max_workers=size) as pool:
            assert list(pool.map(worker,range(size)))==[("prepared",OP)]*size
        with closing(FirstCard(path)) as db:assert db.counts()=={"first":1,"replay":7}
    run_case("eight-first-requests",race_creation)

    def restart(path):
        # An independent process exits after commit but before any result can be recorded.
        subprocess.run([sys.executable,"-B",str(Path(__file__).resolve()),"--claim",str(path.resolve())],
                       check=True,timeout=20)
        with closing(FirstCard(path)) as db:
            assert db.observe(STAY,"first",request_hint="NEW")==("in_flight",OP)
            assert not db.step(OP,"claim",STAY,PROOF,NOW)
            assert db.result(OP,None,authoritative=True)=="pending"
            assert db.observe(STAY,"reopen")==("pending",OP)
            assert not db.step(OP,"reserve",STAY,PROOF,NOW)
    run_case("process-restart-without-receipt",restart)

    for name,event,expected in (
        ("definitive-not-sent",RESP["notSent"],"not_sent"),
        ("unconfirmed-acceptance",RESP["accepted"],"pending"),
        ("explicit-unknown",RESP["unknown"],"pending"),
        ("timeout",None,"pending"),
        ("status-is-not-proof",dict(RESP["unknown"],outcome="succeeded"),"pending"),
        ("other-operation",dict(RESP["written"],operation="SYN-OTHER"),"conflict"),
        ("other-request",dict(RESP["written"],clientRequestRef="SYN-OTHER"),"conflict"),
        ("other-card-on-write",dict(RESP["written"],cardRef="SYN-OTHER"),"conflict"),
        ("no-proof",dict(RESP["written"],writeEvidenceRef=None),"conflict"),
        ("untrusted-receipt",RESP["written"],"pending"),
    ):
        def outcome(path):
            with closing(FirstCard(path)) as db:
                attempt(db)
                assert db.result(OP,event,authoritative=name!="untrusted-receipt")==expected
                assert db.readback(OP,STAY,PROOF,OBS,NOW,authoritative=True)=="blocked"
                assert not db.step(OP,"claim",STAY,PROOF,NOW)
            with closing(FirstCard(path)) as db:
                assert db.observe(STAY,"first",request_hint="CHANGED")== (expected,OP)
                assert not db.step(OP,"claim",STAY,PROOF,NOW)
                assert "readback_match" not in db.counts()
        run_case(name,outcome)

    for field in OBS:
        def mismatched_readback(path):
            with closing(FirstCard(path)) as db:
                attempt(db)
                assert db.result(OP,RESP["written"],authoritative=True)=="written"
                assert db.readback(OP,STAY,PROOF,{**OBS,field:"different"},NOW,authoritative=True)=="conflict"
                assert not db.step(OP,"claim",STAY,PROOF,NOW)
        run_case("readback-"+field,mismatched_readback)

    for field in PROOF:
        def missing_proof(path):
            with closing(FirstCard(path)) as db:
                ready(db)
                partial=PROOF.copy()
                del partial[field]
                assert not db.step(OP,"claim",STAY,partial,NOW),field
                assert not db.step(OP,"claim",STAY,PROOF,NOW)
                assert not db.counts().get("claim")
        run_case("claim-without-"+field,missing_proof)

    for field,value in (("staffSessionRef","SYN-NEW"),("vendorSessionRef","SYN-NEW"),
                        ("issuerBindingRef","SYN-NEW"),("lockBindingRef","SYN-NEW"),
                        ("scopeReadRef","SYN-OTHER"),("wholeCardAllowed",False),
                        ("authorized",1),("automaticActionsOff",False),("online",False),
                        ("manualConfirmation",False),("cardRef","SYN-OTHER")):
        def revoked(path):
            with closing(FirstCard(path)) as db:
                ready(db)
                assert not db.step(OP,"claim",STAY,{**PROOF,field:value},NOW)
        run_case("changed-"+field,revoked)

    for field in STAY:
        def drift(path):
            with closing(FirstCard(path)) as db:
                ready(db)
                changed={**STAY,field:"different"}
                decision,_=db.observe(changed,"first")
                assert decision in ("stay_mismatch","unresolved_scope")
                assert not db.step(OP,"claim",changed,PROOF,NOW)
                assert db.counts()["first"]==1
        run_case("stay-"+field,drift)

    def expiry(path):
        with closing(FirstCard(path)) as db:
            ready(db)
            assert not db.step(OP,"claim",STAY,PROOF,PROOF["expiresAt"])
    run_case("expired-at-boundary",expiry)

    def mismatch(path):
        with closing(FirstCard(path)) as db:
            assert db.observe(STAY,"first")[0]=="prepared"
            assert not db.step(OP,"read",STAY,PROOF,NOW)
            assert not db.step(OP,"claim",STAY,PROOF,NOW)
            assert not db.step(OP,"reserve",STAY,dict(PROOF,authorized=False),NOW)
    run_case("sequence-and-denial",mismatch)

    def query_after_timeout(path):
        with closing(FirstCard(path)) as db:
            attempt(db)
            assert db.result(OP,None,authoritative=True)=="pending"
        with closing(FirstCard(path)) as db:
            assert db.result(OP,RESP["written"],authoritative=True)=="written"
            assert db.readback(OP,STAY,PROOF,OBS,NOW,authoritative=True)=="verified"
            assert db.counts()["claim"]==1
    run_case("lookup-after-timeout",query_after_timeout)

    def late(path):
        with closing(FirstCard(path)) as db:
            attempt(db)
            assert db.result(OP,RESP["written"],authoritative=True)=="written"
            assert db.readback(OP,STAY,PROOF,OBS,PROOF["expiresAt"],authoritative=True)=="conflict"
    run_case("expired-before-readback",late)
    def untrusted_readback(path):
        with closing(FirstCard(path)) as db:
            attempt(db)
            assert db.result(OP,RESP["written"])=="pending"
            assert db.result(OP,RESP["written"],authoritative=True)=="written"
            assert db.readback(OP,STAY,PROOF,OBS,NOW)=="conflict"
    run_case("untrusted-readback",untrusted_readback)
    payload={"synthetic":True,"cases":len(summary),"physicalOperations":0,"traces":summary}
    extra=dict(OBS, site=STAY["site"],property=STAY["property"],reservation=STAY["reservation"],
               purpose="additional", originalOperation=OP, operation="SYN-OP-02", oldCardStillActive=True,
               agreement="SYN-SEPARATE-APPROVAL", cardRef="SYN-CARD-B", clientRequestRef="SYN-REQ-02",
               writeEvidenceRef="SYN-WRITE-02")
    extra["matchedReadback"]={k:extra[k] for k in OBS}
    evidence_cases = [
        ("same",OBS,"replay"),("same-op-different-card",dict(OBS,cardRef="SYN-CARD-B"),"conflict"),
        ("register",dict(purpose="register"),"registration_only"),
        ("separate-proof",extra,"separately_proven"),("no-prior-validity",dict(extra,oldCardStillActive=False),"unverified"),
        ("same-card",dict(extra,cardRef=OBS["cardRef"]),"unverified"),
        ("no-approval",dict(extra,agreement=None),"unverified"),
        ("replacement",dict(extra,purpose="replacement"),"unverified"),
        ("readback-differs",dict(extra,matchedReadback=OBS),"unverified"),
    ]
    for title,value,want in evidence_cases:
        assert additional_review(OBS,value,authoritative=True)==want,title
    assert additional_review(OBS,extra)=="unverified"
    assert additional_review(None,extra,authoritative=True)=="unverified"
    payload["classificationChecks"]=len(evidence_cases)+2
    payload["additionalOperations"]=0
    (out/"result.json").write_text(json.dumps(payload,indent=2)+"\n",encoding="utf8",newline="")
    print("PASS",len(summary),"isolated SQLite scenarios; synthetic state transitions only; no physical I/O")
    return payload

if __name__=="__main__":
    if len(sys.argv)==3 and sys.argv[1]=="--claim":
        with closing(FirstCard(Path(sys.argv[2]))) as state:attempt(state)
    elif len(sys.argv)==2:
        verify(Path(sys.argv[1]))
    else:
        raise SystemExit("Expected one new output folder.")
