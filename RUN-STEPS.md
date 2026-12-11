# Run steps for Nati (Windows, Git Bash)

Do these in order. Lines in grey boxes are commands: copy one box at a time into Git Bash and press Enter. If anything prints an error, stop and paste the error into the chat.

## Tonight's plan (Friday evening, about 1.5 hours of your time)

| When | What | Your time |
|---|---|---|
| Now | Steps 1 to 3: files, two free keys, quick checks | 30 min |
| Then | Step 4: smoke test on one practice task (mostly waiting) | 45 min |
| Then | Steps 6 and 7: freeze, paste the held-out list, start the overnight run | 10 min |
| Overnight | A, B and Best run by themselves (6 to 9 hours). Results are built, zipped and pushed automatically | 0 |
| Saturday, any time | Upload `results-for-claude.zip` here | 2 min |
| Saturday, before 11 PM EAT | Unzip the final docs I send and push | 5 min |

Step 5 is optional: skip it if you're short on time.

**Before you go to bed:** stop the laptop from sleeping. Plug it in, then go to Windows **Settings → System → Power & battery → Screen and sleep** and set "When plugged in, put my device to sleep after" to **Never**. Keep Docker Desktop open.

---

## Step 1. Put the files in your repo (5 min)

1. Download **final-files.zip** to your Downloads folder.
2. Open Git Bash and go to your repo:

       cd ~/Desktop/Projects/tenx/week1/pi-plugin

3. Unzip the files into the repo. This adds new files and doesn't touch `interim/` or `PREDICTIONS.md`:

       unzip -o ~/Downloads/final-files.zip -d .

   If you see `unzip: command not found`, right-click the zip in File Explorer, choose **Extract All**, and pick the `pi-plugin` folder.
4. Check:

       git status

   You should see new folders such as `extension/`, `policy/`, `harbor_agent/` and `scripts/`, plus new .md files.

5. Set up HELDOUT.md. The zip doesn't contain HELDOUT.md itself, so a list you already pasted there is never overwritten. Run this one line. It creates HELDOUT.md if you don't have it, or updates the policy version in it if you do:

       if [ -f HELDOUT.md ]; then sed -i -E 's/\*\*1\.[01]\.0\*\*/**2.0.0**/' HELDOUT.md; else cp HELDOUT.start.md HELDOUT.md; fi; grep "policy version" HELDOUT.md

   It should print a line ending in `policy version **2.0.0**.`

## Step 2. Get two free keys and put them in a .env file (15 min, $0)

This follows the tutors' "Free API keys" guide: **A and B come from two different providers, and you spend $0.** A is Google's Gemini 4 Hydrogen and B is Mistral Small. No card is needed for either.

**Key 1: Google (for A and the strong tier)**
1. Go to https://aistudio.google.com and sign in with a Google account.
2. Click **Get API key**, then **Create API key**. Let it create a new project. Copy the key.
3. Optional, and it helps with the daily limit: Google counts limits per *project*, not per key. Click **Create API key** again, choose **Create in new project**, and copy that key too. You can make up to 4 extra.

**Key 2: Mistral (for B and the mid and cheap tiers)**
1. Go to https://console.mistral.ai and sign up.
2. Choose the **Experiment** plan (free). It verifies your phone number by SMS.
3. Open **API Keys**, click **Create new key**, and copy it. It is shown only once.

**Put them in .env**
1. Open Notepad from Git Bash:

       notepad .env

2. Type these lines with your real keys. Leave out the `_2` line if you made only one Google key. Then save and close:

       GEMINI_API_KEY=...your first Google key...
       GEMINI_API_KEY_2=...a Google key from a second project (optional)...
       MISTRAL_API_KEY=...your Mistral key...

3. Check that Git ignores the file. This must print `.env`:

       git check-ignore .env

   If it prints nothing, **stop and tell me**. Never commit your keys.

4. Write down today's limits for the report. Open https://aistudio.google.com/rate-limit (Google) and the **Limits** page in the Mistral console, and take a screenshot of each. The tutors ask for "the limits you saw on each dashboard".

## Step 3. Check your tools (2 min)

Run each line. The comment after `#` says what you should see.

    docker ps              # a table header, no error (Docker Desktop must be open)
    harbor --version       # 0.28.0
    node -v                # v20 or newer
    python --version       # any Python 3

If `harbor --version` isn't 0.28.0, run `uv tool install harbor==0.28.0 --force`.

Run the plugin's own tests. This takes 2 seconds and uses no API key:

    npm test

You should see `# pass 11` and `# fail 0`. If it says `bad option`, your Node is older than 22. Skip this check, because Harbor installs its own Node inside the container.

## Step 4. Smoke test: one task on A, B and the router (about 45 min, $0)

The tutors ask you to check that each provider takes Pi's full first request (about 33K tokens) and finishes a tool call **before** you commit. These three runs do that on a practice task, not a held-out one. Run them one after another:

    echo "BerriAI__litellm-14715" > tuning-ids.txt
    N=1 bash scripts/run_config.sh A    tuning-ids.txt smoke-A
    N=1 bash scripts/run_config.sh B    tuning-ids.txt smoke-B
    N=1 bash scripts/run_config.sh best tuning-ids.txt smoke-best

Collect them and look at the receipts:

    python scripts/collect.py jobs/smoke-A jobs/smoke-B jobs/smoke-best
    cat runs/*/BerriAI__litellm-14715/*/receipt.txt
    python scripts/explain_decision.py 1

**Send me a screenshot of the outputs.** I'm checking three things: each config made several calls (so the first big request and the tool calls went through), the receipt shows token counts, and nothing failed with "not found" or "API key not valid". If Gemini fails with an error about "thinking" or "budget", paste it to me and I'll send a fix.

## Step 5 (optional). The model-switch test for requirement 9 (about 20 min, $0)

    N=1 bash scripts/run_config.sh probe tuning-ids.txt probe-test
    cat jobs/probe-test/*/agent/setmodel-probe.jsonl

Send me what it prints. It shows whether Pi used the new model straight away or only later.

## Step 6. Freeze the plugin (before you paste the held-out list)

Do this **before** you paste the list into HELDOUT.md, so the commit history shows the plugin was fixed first:

    git add -A
    git commit -m "Final: router plugin (policy 2.0.0, free Google + Mistral keys, Best = rules engine)"
    git tag v1.0-frozen
    git push
    git push --tags

## Step 7. When the held-out list arrives (Friday)

1. Open HELDOUT.md:

       notepad HELDOUT.md

   Paste the list **exactly as given** under the last line, then save. Commit it straight away:

       git add HELDOUT.md
       git commit -m "Add shared held-out list"
       git push

2. Start the overnight run. This one command runs A and B at the same time, then Best, then builds RESULTS.md, makes `results-for-claude.zip` and pushes the results to GitHub:

       bash scripts/overnight.sh

   Leave the Git Bash window open and go to bed. Progress goes to `overnight.log`. To check it from another window: `tail overnight.log`.

   Free plans have rate limits. The router waits, retries and moves on to your next Google key by itself, so "429" lines in `overnight-A.log` are normal.

## Step 8. Saturday: send me the results (2 min)

When `overnight.log` ends with **All done.**, upload `results-for-claude.zip` (in the repo folder) here in the chat. I'll write FAILURES, CLAIMS and MEMO from it and send you the final docs zip.

If the zip is missing, run these three lines and upload the zip again:

    python scripts/collect.py jobs/heldout-A jobs/heldout-B jobs/heldout-best
    python scripts/results.py && python scripts/check_predictions.py
    zip -r results-for-claude.zip RESULTS.md runs traces failures overnight*.log

## Step 9. Final push (before 11 PM EAT Saturday)

After I send the final docs, unzip them into the repo again, then:

    git add -A
    git commit -m "Final submission: results, failures, claims, memo"
    git push

Submit the repo link and the commit hash. Get the hash with `git log -1 --format=%H`.

## Step 10. Interview practice

    python scripts/explain_decision.py 5 --seed 1

For each of the 5 decisions, practise saying out loud:
1. which model ran
2. why (the engine's reason and the rule that fired)
3. what staying on the previous model would have cost (the "stay" number)
