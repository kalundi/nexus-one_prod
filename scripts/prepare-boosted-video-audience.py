"""Build the boosted-video broadcast audience from the approved outreach audience.

The platform campaigns draw from data/montgomery-tier-a-outreach-pilot.json.
This broadcast goes to that same audience plus the verified service requesters
who are not in it (data/boosted-video-audience-additions.json), minus Winter
Growth, which declined outreach on 2026-11-24 and is excluded entirely.

Existing suppression and delivery records always take precedence at send time:
the automation imports Postmark suppressions and rechecks the local
outreach_suppressions table before every individual send, so addresses that
were suppressed after this file is built are still excluded by the platform.

Usage: python scripts/prepare-boosted-video-audience.py
Writes data/boosted-video-outreach-audience.json in the pilot audience shape.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PILOT = ROOT / "data" / "montgomery-tier-a-outreach-pilot.json"
ADDITIONS = ROOT / "data" / "boosted-video-audience-additions.json"
DESTINATION = ROOT / "data" / "boosted-video-outreach-audience.json"

# Winter Growth declined outreach (2026-11-24, "we have our own
# transportation"); none of its addresses may receive this broadcast.
EXCLUDED_DOMAINS = {"wintergrowthinc.org"}


def main():
    pilot = json.loads(PILOT.read_text(encoding="utf-8"))
    additions = json.loads(ADDITIONS.read_text(encoding="utf-8"))

    recipients = []
    seen = set()
    excluded = 0
    for recipient in pilot["recipients"]:
        email = recipient["email"].strip().lower()
        if email.rsplit("@", 1)[-1] in EXCLUDED_DOMAINS:
            excluded += 1
            continue
        if email in seen:
            continue
        seen.add(email)
        recipients.append(recipient)
    added = 0
    for recipient in additions["recipients"]:
        email = recipient["email"].strip().lower()
        if email in seen or email.rsplit("@", 1)[-1] in EXCLUDED_DOMAINS:
            continue
        seen.add(email)
        recipients.append(recipient)
        added += 1

    payload = {
        "source": "montgomery-tier-a-outreach-pilot.json + boosted-video-audience-additions.json (Winter Growth excluded)",
        "selection": {
            "audience": "Montgomery Tier A outreach audience plus verified service requesters",
            "excludedDomains": sorted(EXCLUDED_DOMAINS),
            "limit": len(recipients),
        },
        "eligibleCount": len(recipients),
        "recipients": recipients,
    }
    DESTINATION.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({
        "pilot": len(pilot["recipients"]), "excluded": excluded,
        "additions": added, "selected": len(recipients),
        "output": str(DESTINATION),
    }))


if __name__ == "__main__":
    main()
