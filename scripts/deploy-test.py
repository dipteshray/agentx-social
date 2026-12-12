#!/usr/bin/env python3
"""Deploy the current code to the TEST Worker only (agentx-social-test).

Same credential mechanism as scripts/deploy.py (Cloudflare API Token
connector surrogate via dynamic_credentials). The test Worker's secrets
(TURSO_* for the test DB) are already set on it and are not touched.
Usage (from the repo root): python3 scripts/deploy-test.py
"""
import os
import subprocess
import sys

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import dynamic_credential_entry

entry = dynamic_credential_entry("custom.cloudflare-api-token")
surrogate = entry["surrogate"]
env = dict(os.environ)
env["CLOUDFLARE_API_TOKEN"] = surrogate
proc = subprocess.run(
    ["./node_modules/.bin/wrangler", "deploy", "--name", "agentx-social-test"],
    env=env, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
)
sys.exit(proc.returncode)
