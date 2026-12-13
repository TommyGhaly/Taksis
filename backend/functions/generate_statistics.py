#!/usr/bin/env python3
"""
Generate the attendance statistics spreadsheets on demand.

Statistics live in their own Google Spreadsheets, separate from the attendance
grids the weekly job maintains. Each church ends up with four files:

    attendance.xlsx                 grades, one worksheet each   (weekly job)
    servants_attendance.xlsx        servants grid                (weekly job)
    sunday_school_statistics.xlsx   per-student stats            (weekly job + this script)
    servants_statistics.xlsx        per-servant stats            (weekly job + this script)

On SharePoint they land in Reports/Sunday School/<school year>/ and
Reports/Servants Meeting/<school year>/.

ONE-TIME SETUP, per church. The service account has no Drive storage of its
own and so cannot create spreadsheets - create them yourself, share them with
the service account as Editor, then register them:

    python generate_statistics.py --whoami          # who to share with
    python generate_statistics.py --church "Wayland" \\
        --register-sunday-school "<url>" --register-servants "<url>"

After that the IDs live on the church document and are reused every run.

Run it whenever you want the numbers refreshed:

    python generate_statistics.py                      # everything, every church
    python generate_statistics.py --sunday-school      # Sunday School only
    python generate_statistics.py --servants           # Servants Meeting only
    python generate_statistics.py --church "Wayland"
    python generate_statistics.py --dry-run            # print, touch nothing
    python generate_statistics.py --no-upload          # skip SharePoint
    python generate_statistics.py --list-churches
    python generate_statistics.py --school-year 2024   # backfill 2024-2025's file

Statistics are computed per person - one row per student and per servant -
grouped by grade for Sunday School. See attendance_statistics.py for what each
column means.
"""

import argparse
import os
import sys
import tempfile
import time

import attendance_statistics
import attendance_sheets
import servants_attendance_sheets
import statistics_export


# === OUTPUT HELPERS ===
def log(message=""):
    print(message)
    sys.stdout.flush()


def format_pct(value):
    return "  n/a" if value is None else "%4.0f%%" % value


ROW_FORMAT = "%s%-22s %5s %5s %-9s %5s %5s  %-20s %s"


def print_rows(section_title, rows, indent="    "):
    """Print a section's rows as a plain table for --dry-run."""
    if section_title:
        log("%s%s" % (indent, section_title))
    log(ROW_FORMAT % (indent, "Name", "Att%", "Adj%", "Confidence", "Mark%",
                      "Cons%", "Pattern", "Status"))
    for row in rows:
        log(ROW_FORMAT % (
            indent,
            row["name"][:22],
            format_pct(row["attendance_pct"]),
            format_pct(row["adjusted_pct"]),
            row["confidence"],
            format_pct(row["marked_pct"]),
            format_pct(row["consistency_pct"]),
            row["pattern"],
            row["status"],
        ))


def print_sections(sections):
    for section in sections:
        log()
        log("  %s" % section["title"])
        log("  " + "-" * 76)
        blocks = [(label, rows) for label, rows in section.get("blocks", []) if rows]
        for label, rows in blocks:
            print_rows(label if len(blocks) > 1 else "", rows)
        summary = attendance_statistics.summarize_rows(
            section.get("summary_label") or section["title"],
            [r for _label, rows in blocks for r in rows],
        )
        if summary:
            log(ROW_FORMAT % (
                "    ", "→ OVERALL",
                format_pct(summary["attendance_pct"]),
                format_pct(summary["adjusted_pct"]),
                summary["confidence"],
                format_pct(summary["marked_pct"]),
                format_pct(summary["consistency_pct"]),
                summary["pattern"],
                summary["status"],
            ))


def service_account_email():
    return statistics_export.get_service_account_email(
        attendance_sheets.get_file_path("credentials.json")
    )


def register(db, client, args):
    """
    Attach existing spreadsheets to churches (--register-* flags).

    Requires --church, because writing an ID onto the wrong church would
    silently point statistics at another church's spreadsheet.
    """
    targets = []
    if args.register_sunday_school:
        targets.append((statistics_export.SUNDAY_SCHOOL_STATS_FIELD,
                        "Sunday School", args.register_sunday_school))
    if args.register_servants:
        targets.append((statistics_export.SERVANTS_STATS_FIELD,
                        "Servants Meeting", args.register_servants))

    if not args.church:
        log("❌ --church is required when registering a spreadsheet.")
        log("   It says which church the spreadsheet belongs to.")
        return 1

    matches = list(churches_for(db, args.church))
    if not matches:
        log("❌ No church matches %r. Try --list-churches." % args.church)
        return 1
    if len(matches) > 1:
        log("❌ %r matches %d churches; be more specific:" % (args.church, len(matches)))
        for _c, name, _d in matches:
            log("     %s" % name)
        return 1

    church, church_name, _church_data = matches[0]
    log("Registering for %s\n" % church_name)

    failures = 0
    for field, label, value in targets:
        spreadsheet, error = statistics_export.register_stats_spreadsheet(
            client, church.reference, field, value
        )
        if error:
            log("  ❌ %s: %s" % (label, error))
            failures += 1
        else:
            log("  ✅ %s → %s" % (label, spreadsheet.title))
            log("     %s" % spreadsheet.url)

    if not failures:
        log("\nDone. Now run the script normally to fill them in.")
    return 1 if failures else 0


def churches_for(db, church_filter):
    """Yield (church_snapshot, church_name, church_data) honouring --church."""
    for church in db.collection("churches").get():
        name = church.id
        if church_filter and church_filter.lower() not in name.lower():
            continue
        yield church, name, (church.to_dict() or {})


def build_and_deliver(year_sheets, church_name, file_name, uploader, args):
    """
    Build the printable .xlsx, then save and/or upload it.

    Args:
        year_sheets: ordered (worksheet_title, sections, title, subtitle)
            tuples - the current school year first, then the prior year.
        uploader: the module that owns this domain's SharePoint folder.
            Sunday School and Servants Meeting publish to *different* folders,
            so the statistics file must be sent by the same module that sends
            its matching attendance file.
    """
    if args.save_xlsx:
        os.makedirs(args.save_xlsx, exist_ok=True)
        path = os.path.join(args.save_xlsx, file_name)
    else:
        handle, path = tempfile.mkstemp(suffix=".xlsx")
        os.close(handle)

    try:
        written = attendance_statistics.write_statistics_workbook(path, year_sheets)
        if not written:
            log("    ⚠️  Could not build the Excel file")
            return

        if args.save_xlsx:
            log("    📄 %s" % path)

        # SharePoint is only configured for the one church.
        if args.no_upload or church_name != attendance_sheets.TARGET_CHURCH_NAME:
            return

        ok = statistics_export.upload_stats_to_sharepoint(
            path,
            file_name,
            uploader.get_microsoft_access_token,
            uploader.upload_to_sharepoint,
            attendance_sheets.get_file_path("microsoft_config.json"),
            school_year=backfill_label(args),
        )
        log("    %s SharePoint: %s" % ("✅" if ok else "⚠️ ", file_name))

    finally:
        if not args.save_xlsx:
            try:
                os.remove(path)
            except OSError:
                pass


def backfill_label(args):
    """The --school-year folder label ("2024-2025"), or None for the current year."""
    start = getattr(args, "school_year", None)
    return None if start is None else attendance_statistics.school_year_label(start)


def year_windows(current=None):
    """
    The school years to report, newest first: ``current`` (the year it
    started in; defaults to this school year) and the one before it.

    Returns (start_year, label, weeks, worksheet_title) tuples. The prior year
    is included so a rise or fall can be seen; it is dropped later if no
    records fall inside it.
    """
    if current is None:
        current = attendance_statistics.current_school_year()
    return [
        (current, attendance_statistics.school_year_label(current),
         attendance_statistics.school_year_weeks(current),
         statistics_export.STATS_WORKSHEET_TITLE),
        (current - 1, attendance_statistics.school_year_label(current - 1),
         attendance_statistics.school_year_weeks(current - 1),
         statistics_export.PRIOR_YEAR_WORKSHEET_TITLE),
    ]


def has_records(people_dates, weeks):
    """True when at least one person was marked inside this window."""
    window = set(weeks)
    return any(window & set(dates) for dates in people_dates)


def write_year_sheets(spreadsheet, year_sheets, ensure_size=None, retry=None):
    """Write each school year onto its own worksheet. Returns sheets written."""
    written = 0
    for worksheet_title, sections, title, subtitle in year_sheets:
        worksheet = statistics_export.get_stats_worksheet(spreadsheet, worksheet_title)
        if attendance_statistics.write_statistics_worksheet(
            worksheet, sections, title=title, subtitle=subtitle,
            ensure_size=ensure_size, retry=retry,
        ):
            written += 1
    return written


# === SUNDAY SCHOOL ===
def generate_sunday_school(db, client, sheet_creds, args):
    """Build (and optionally write) Sunday School statistics for each church."""
    log("=" * 78)
    log("SUNDAY SCHOOL")
    log("=" * 78)

    written = 0
    skipped = 0

    for church, church_name, church_data in churches_for(db, args.church):
        if statistics_export.SUNDAY_SCHOOL_SOURCE_FIELD not in church_data:
            log("\n%s — no Sunday School sheet configured, skipping" % church_name)
            skipped += 1
            continue

        log("\n%s" % church_name)

        try:
            cache = attendance_sheets.OptimizedAttendanceCache()
            cache.fetch_all_data_batch(church.reference.collection("Sunday School"))

            year_sheets = []
            for _start, label, weeks, worksheet_title in year_windows(args.school_year):
                # Same fixed window for every grade, so percentages are
                # comparable across grades rather than each grade having its
                # own earliest-record denominator.
                stats_input = attendance_sheets.collect_stats_input(cache, weeks)
                if not stats_input:
                    continue

                people = [d for _g, students, servants, _w in stats_input
                          for d in list(students.values()) + list(servants.values())]
                if not has_records(people, weeks):
                    log("  %s: no records in this window, skipping" % label)
                    continue

                sections = attendance_sheets.build_sunday_school_sections(stats_input)
                count = sum(len(rows) for s in sections for _l, rows in s["blocks"])
                log("  %s: %d grades, %d people, %d weeks"
                    % (label, len(sections), count, len(weeks)))
                year_sheets.append((
                    worksheet_title, sections,
                    "SUNDAY SCHOOL ATTENDANCE STATISTICS — %s" % label,
                    attendance_statistics.build_subtitle(label),
                ))

            if not year_sheets:
                log("  No attendance data found, skipping")
                skipped += 1
                continue

            if args.dry_run:
                print_sections(year_sheets[0][1])
                written += 1
                continue

            if args.school_year is not None:
                # Backfill: the Google statistics sheet always shows the
                # current year, so only that year's .xlsx is built and filed.
                build_and_deliver(
                    year_sheets, church_name,
                    statistics_export.SUNDAY_SCHOOL_STATS_FILENAME,
                    attendance_sheets, args,
                )
                written += 1
                continue

            spreadsheet, error = statistics_export.open_stats_spreadsheet(
                client, church_data, statistics_export.SUNDAY_SCHOOL_STATS_FIELD,
            )
            if spreadsheet is None:
                log(statistics_export.missing_sheet_help(
                    church_name, "Sunday School",
                    statistics_export.SUNDAY_SCHOOL_STATS_TITLE,
                    service_account_email(), "--register-sunday-school",
                ) if error == "unregistered" else "  ❌ %s" % error)
                skipped += 1
                continue

            if write_year_sheets(spreadsheet, year_sheets,
                                 attendance_sheets.ensure_worksheet_size,
                                 attendance_sheets.retry_with_backoff):
                log("  ✅ Statistics written (%d year sheet(s))" % len(year_sheets))
                log("    %s" % spreadsheet.url)
                build_and_deliver(
                    year_sheets, church_name,
                    statistics_export.SUNDAY_SCHOOL_STATS_FILENAME,
                    attendance_sheets, args,
                )
                written += 1
            else:
                log("  ⚠️  Statistics were not written")
                skipped += 1

        except Exception as e:
            log("  ❌ Failed: %s" % e)
            skipped += 1

    return written, skipped


# === SERVANTS MEETING ===
def generate_servants(db, client, sheet_creds, args):
    """Build (and optionally write) Servants Meeting statistics for each church."""
    log()
    log("=" * 78)
    log("SERVANTS MEETING")
    log("=" * 78)

    written = 0
    skipped = 0

    for church, church_name, church_data in churches_for(db, args.church):
        if statistics_export.SERVANTS_SOURCE_FIELD not in church_data:
            log("\n%s — no Servants Meeting sheet configured, skipping" % church_name)
            skipped += 1
            continue

        log("\n%s" % church_name)

        try:
            servants_ref = church.reference.collection("Servants Meeting")
            servant_dict = servants_attendance_sheets.get_servants_data(servants_ref, db)

            if not servant_dict:
                log("  No servants found, skipping")
                skipped += 1
                continue

            year_sheets = []
            for _start, label, weeks, worksheet_title in year_windows(args.school_year):
                people = [dict(records or []) for records in servant_dict.values()]
                if not has_records(people, weeks):
                    log("  %s: no records in this window, skipping" % label)
                    continue

                sections = servants_attendance_sheets.build_servants_sections(
                    servant_dict, weeks
                )
                log("  %s: %d servants, %d weeks"
                    % (label, len(servant_dict), len(weeks)))
                year_sheets.append((
                    worksheet_title, sections,
                    "SERVANTS MEETING ATTENDANCE STATISTICS — %s" % label,
                    attendance_statistics.build_subtitle(label),
                ))

            if not year_sheets:
                log("  No attendance data found, skipping")
                skipped += 1
                continue

            if args.dry_run:
                print_sections(year_sheets[0][1])
                written += 1
                continue

            if args.school_year is not None:
                # Backfill: the Google statistics sheet always shows the
                # current year, so only that year's .xlsx is built and filed.
                build_and_deliver(
                    year_sheets, church_name,
                    statistics_export.SERVANTS_STATS_FILENAME,
                    servants_attendance_sheets, args,
                )
                written += 1
                continue

            spreadsheet, error = statistics_export.open_stats_spreadsheet(
                client, church_data, statistics_export.SERVANTS_STATS_FIELD,
            )
            if spreadsheet is None:
                log(statistics_export.missing_sheet_help(
                    church_name, "Servants Meeting",
                    statistics_export.SERVANTS_STATS_TITLE,
                    service_account_email(), "--register-servants",
                ) if error == "unregistered" else "  ❌ %s" % error)
                skipped += 1
                continue

            if write_year_sheets(spreadsheet, year_sheets):
                log("  ✅ Statistics written (%d year sheet(s))" % len(year_sheets))
                log("    %s" % spreadsheet.url)
                build_and_deliver(
                    year_sheets, church_name,
                    statistics_export.SERVANTS_STATS_FILENAME,
                    servants_attendance_sheets, args,
                )
                written += 1
            else:
                log("  ⚠️  Statistics were not written")
                skipped += 1

        except Exception as e:
            log("  ❌ Failed: %s" % e)
            skipped += 1

    return written, skipped


def _weekly_job_context():
    db = attendance_sheets.initialize_firebase()
    client, sheet_creds = attendance_sheets.initialize_google_sheets()
    args = argparse.Namespace(
        church=None, dry_run=False, no_upload=False, save_xlsx=None,
        school_year=None,
    )
    return db, client, sheet_creds, args


def refresh_sunday_school_statistics():
    """
    Weekly-job entry point: rewrite every church's Sunday School statistics
    spreadsheet and upload its .xlsx, same as running
    ``python generate_statistics.py --sunday-school``.

    Churches without a registered statistics sheet are skipped (logged).
    """
    return generate_sunday_school(*_weekly_job_context())


def refresh_servants_statistics():
    """
    Weekly-job entry point for Servants Meeting, same as running
    ``python generate_statistics.py --servants``.
    """
    return generate_servants(*_weekly_job_context())


def list_churches(db):
    log("Churches:")
    for church in db.collection("churches").get():
        data = church.to_dict() or {}
        tags = []
        if statistics_export.SUNDAY_SCHOOL_SOURCE_FIELD in data:
            tags.append("sunday-school")
        if statistics_export.SERVANTS_SOURCE_FIELD in data:
            tags.append("servants")
        if statistics_export.SUNDAY_SCHOOL_STATS_FIELD in data:
            tags.append("ss-stats")
        if statistics_export.SERVANTS_STATS_FIELD in data:
            tags.append("servants-stats")
        log("  %-50s %s" % (church.id, ", ".join(tags) or "no sheets configured"))


# === ENTRY POINT ===
def main():
    parser = argparse.ArgumentParser(
        description="Generate the attendance statistics spreadsheets on demand.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("--sunday-school", action="store_true",
                        help="Only regenerate Sunday School statistics.")
    parser.add_argument("--servants", action="store_true",
                        help="Only regenerate Servants Meeting statistics.")
    parser.add_argument("--church", metavar="NAME",
                        help="Only process churches whose name contains NAME "
                             "(case-insensitive).")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print the statistics to the terminal without "
                             "creating or writing anything.")
    parser.add_argument("--no-upload", action="store_true",
                        help="Skip the SharePoint upload (Google Sheets only).")
    parser.add_argument("--save-xlsx", metavar="DIR",
                        help="Also keep the printable .xlsx files in DIR "
                             "instead of deleting them after upload.")
    parser.add_argument("--school-year", metavar="START", type=int,
                        help="Build a past school year's .xlsx (e.g. 2024 for "
                             "2024-2025) and file it in that year's SharePoint "
                             "folder. Leaves the Google statistics sheets alone.")
    parser.add_argument("--register-sunday-school", metavar="URL_OR_ID",
                        help="Attach an existing spreadsheet as this church's "
                             "Sunday School statistics sheet. Needs --church.")
    parser.add_argument("--register-servants", metavar="URL_OR_ID",
                        help="Attach an existing spreadsheet as this church's "
                             "Servants Meeting statistics sheet. Needs --church.")
    parser.add_argument("--list-churches", action="store_true",
                        help="List the churches and their configured sheets, "
                             "then exit.")
    parser.add_argument("--whoami", action="store_true",
                        help="Print the service account address that "
                             "spreadsheets must be shared with, then exit.")
    args = parser.parse_args()

    if args.whoami:
        log("Share your statistics spreadsheets (as Editor) with:")
        log("  %s" % service_account_email())
        return 0

    # Neither flag given means both.
    do_sunday_school = args.sunday_school or not args.servants
    do_servants = args.servants or not args.sunday_school

    registering = bool(args.register_sunday_school or args.register_servants)

    start = time.time()

    try:
        db = attendance_sheets.initialize_firebase()
    except Exception as e:
        log("❌ Could not connect to Firebase: %s" % e)
        log("   Check that firebase_admin.json exists in this directory.")
        return 1

    if args.list_churches:
        list_churches(db)
        return 0

    client = None
    sheet_creds = None
    if not args.dry_run or registering:
        try:
            client, sheet_creds = attendance_sheets.initialize_google_sheets()
        except Exception as e:
            log("❌ Could not connect to Google Sheets: %s" % e)
            log("   Check that credentials.json exists in this directory.")
            return 1

    if registering:
        return register(db, client, args)

    if args.dry_run:
        log("DRY RUN - no spreadsheets will be created, written or uploaded\n")

    written = 0
    skipped = 0

    if do_sunday_school:
        w, s = generate_sunday_school(db, client, sheet_creds, args)
        written += w
        skipped += s

    if do_servants:
        w, s = generate_servants(db, client, sheet_creds, args)
        written += w
        skipped += s

    log()
    log("=" * 74)
    log("Done in %.1fs — %d updated, %d skipped" % (time.time() - start, written, skipped))
    log("=" * 74)

    return 0 if written else 1


if __name__ == "__main__":
    sys.exit(main())
