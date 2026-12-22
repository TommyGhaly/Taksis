"""
test_audit.py - The schedule audit's diffing and entry keys.

  1. The endpoint and the trigger derive the same entry id from one commit.
  2. Diffs are about people, not slot positions.
  3. A bare status write is read as that person's own answer.
  4. Marking someone unavailable for a week they aren't on writes nothing to
     it, so the audit can't borrow the last write's commit time.

    venv/bin/python -m tests.test_audit
"""
import copy
import sys
from unittest import mock

from google.cloud.firestore_v1.types import write
from google.events.cloud.firestore_v1.types import data as event_data
from google.protobuf.timestamp_pb2 import Timestamp

from files import schedule_generation
from files.audit import diff_schedule, entry_id, infer_action

FAILURES = []


def check(name, condition, detail=""):
    if condition:
        print(f"ok    {name}")
    else:
        print(f"FAIL  {name}{(' - ' + detail) if detail else ''}")
        FAILURES.append(name)


def person(uid, status=None):
    slot = {"uid": uid, "name": uid.title()}
    if status:
        slot["status"] = status
    return slot


NA = {"name": "N/A", "uid": "0b6c-placeholder"}


def week(**overrides):
    base = {
        "gospel": person("gabe"),
        "pauline": person("paul"),
        "altar": [person("andy"), person("abe")],
        "extra": [person("ezra"), person("eli")],
    }
    base.update(overrides)
    return base


def test_entry_ids_agree():
    ts = Timestamp(seconds=1793750400, nanos=123456789)
    from_write = write.WriteResult(update_time=ts).update_time
    from_trigger = event_data.Document(update_time=ts).update_time
    check(
        "endpoint and trigger key the same commit identically",
        entry_id("11-08-26", from_write) == entry_id("11-08-26", from_trigger)
        == "11-08-26_1793750400123456789",
    )


def test_swap():
    after = week(gospel=person("ezra"), extra=[person("gabe"), person("eli")])
    changes = {c["uid"]: (c["from"], c["to"]) for c in diff_schedule(week(), after)}
    check("swap records both people", changes == {
        "gabe": ("gospel", "extra"), "ezra": ("extra", "gospel"),
    }, str(changes))


def test_altar_shift_is_not_a_change():
    # andy leaves; abe moves from index 1 to 0. Only andy changed.
    after = week(altar=[person("abe")], extra=[person("andy"), person("ezra"), person("eli")])
    changes = diff_schedule(week(), after)
    check("index shift within altar is ignored",
          [c["uid"] for c in changes] == ["andy"], str(changes))


def test_vacated_slot():
    after = week(gospel=dict(NA))
    changes = diff_schedule(week(), after)
    check("vacating to N/A shows the person leaving, no phantom arrival",
          [(c["uid"], c["from"], c["to"]) for c in changes] == [("gabe", "gospel", None)],
          str(changes))


def test_status_answer():
    after = week(gospel=person("gabe", "unsure"))
    changes = diff_schedule(week(), after)
    check("status change is recorded with before and after",
          changes == [{"uid": "gabe", "name": "Gabe", "from": "gospel", "to": "gospel",
                       "statusBefore": None, "statusAfter": "unsure"}], str(changes))
    action, actor = infer_action(week(), after, changes)
    check("a lone status write is the person's own answer",
          action == "availability_response" and actor["uid"] == "gabe" and actor["inferred"])


def test_creation_lists_lineup_only():
    changes = diff_schedule(None, week())
    check("new week lists who was scheduled, not the extra pool",
          sorted(c["uid"] for c in changes) == ["abe", "andy", "gabe", "paul"], str(changes))
    check("new week is attributed to generation",
          infer_action(None, week(), changes)[0] == "schedule_created")


def test_noop_write():
    renamed = week(gospel={"uid": "gabe", "name": "Gabriel"})
    check("a rename moves nobody", diff_schedule(week(), renamed) == [])


class _Doc:
    """Just enough of a Firestore document for unavailable()."""

    def __init__(self, store, path):
        self.store, self.path = store, path

    def collection(self, name):
        return _Col(self.store, self.path + (name,))

    def get(self):
        data = self.store.get(self.path)
        snap = mock.Mock()
        snap.exists = data is not None
        snap.to_dict = lambda: copy.deepcopy(data)
        return snap

    def set(self, data, merge=False):
        self.store[self.path] = {**(self.store.get(self.path) or {}), **copy.deepcopy(data)}

    def update(self, data):
        self.store.setdefault("_updates", []).append(self.path)
        self.set(data)
        return mock.Mock(update_time="new-commit")


class _Col:
    def __init__(self, store, path):
        self.store, self.path = store, path

    def document(self, name):
        return _Doc(self.store, self.path + (name,))


def _mark_unavailable(uid, action):
    """Runs unavailable() on week() and says what it wrote and logged."""
    store = {("churches", "c", "schedule", "w"): week()}
    client = mock.Mock()
    client.collection = lambda name: _Col(store, (name,))
    logged = []
    with mock.patch.object(schedule_generation.firestore, "Client", return_value=client), \
         mock.patch.object(schedule_generation, "people_context", return_value=[]), \
         mock.patch.object(schedule_generation, "create_extra_deacons",
                           return_value=([], {"unavailable_uids": set()})), \
         mock.patch.object(schedule_generation, "find_replacement", return_value=NA), \
         mock.patch.object(schedule_generation, "update_attendance"), \
         mock.patch.object(schedule_generation, "record_action",
                           side_effect=lambda *a, **k: logged.append(("action", a[3], a[2]))), \
         mock.patch.object(schedule_generation, "record_event",
                           side_effect=lambda *a, **k: logged.append(("event", a[2]))):
        schedule_generation.unavailable(
            {"church": "c", "week": "w", "uid": uid, "family": False},
            audit_actor={"uid": uid, "name": uid}, audit_action=action,
        )
    return store.get("_updates", []), logged


def test_unavailable_off_sheet():
    writes, logged = _mark_unavailable("stranger", "left_schedules")
    check("leaving a week you aren't on writes nothing to it", writes == [], str(writes))
    check("...and logs nothing", logged == [], str(logged))

    writes, logged = _mark_unavailable("stranger", "marked_unavailable")
    check("saying you're away from a week you aren't on writes nothing", writes == [])
    check("...but logs it under its own id", logged == [("event", "marked_unavailable")], str(logged))

    writes, logged = _mark_unavailable("ezra", "left_schedules")
    check("leaving the extra pool writes the week", len(writes) == 1, str(writes))
    check("...and merges onto that write", logged == [("action", "left_schedules", "new-commit")], str(logged))

    writes, logged = _mark_unavailable("gabe", "marked_unavailable")
    check("vacating a role writes the week", len(writes) == 1)
    check("...and merges onto that write", logged == [("action", "marked_unavailable", "new-commit")], str(logged))


def main():
    test_entry_ids_agree()
    test_swap()
    test_altar_shift_is_not_a_change()
    test_vacated_slot()
    test_status_answer()
    test_creation_lists_lineup_only()
    test_noop_write()
    test_unavailable_off_sheet()

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) failed: {', '.join(FAILURES)}")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
