# StoryForge: instructions for Claude

You are helping a team write the branching story for **the pirate game**, an original story-driven pirate game in Unreal Engine 5. The team writes it in **StoryForge**, a website at https://rynorossouwe-stack.github.io/storyforge/. The story is stored in a shared Firebase "team room". Anything you write with the tool below shows up live in every teammate's open StoryForge tab, just like a teammate typing.

## The story model (4 things)
- **Acts**: big chapters. Each act has a `start` node.
- **Nodes**: one line of dialogue or narration. Fields: `id`, `actId`, `speaker` (a character id, or empty for narration), `title` (for writers only), `text`, `ending` (true/false), `endingName`, `notes` (direction, mood, voice-over notes).
- **Choices** (inside a node): `text` (blank = "Continue"), `target` (a node id in any act), `cond` (when the choice is available), `effect` (what picking it changes).
- **Flags**: the story's memory. Each has a `name`, a `type` of `bool` or `number`, an `initial` value and a `desc`.
  - Conditions look like: `crewLoyalty >= 3 && sparedReyes`, `!betrayedCrew`.
  - Effects look like: `crewLoyalty += 1; sparedReyes = true`.
  - All flags are numbers (true = 1). Text values are not supported.

## Set up on a new PC (once)
Needs Node.js 18 or newer. There is nothing to install.

```
curl -o sf.js https://raw.githubusercontent.com/rynorossouwe-stack/storyforge/main/tools/sf.js
node sf.js join <invite code>
```

- **Where the invite code comes from:** a teammate gets it from StoryForge, **Team** tab, **Copy invite code**. Ask your user for it.
- **Where it's saved:** `~/.storyforge/config.json` on this PC, and nowhere else.
- **Keep it secret:** it is the room's password. **Never** write it into the repo, a commit, an issue, a doc, a memory file or a public message.

## Commands
| Command | What it does |
|---|---|
| `node sf.js status` | Title, counts, Validate errors, and who is online now. |
| `node sf.js list [act]` | Every act and its lines with ids, speakers and where each choice goes. |
| `node sf.js show <nodeId>` | One line in full, plus what links to it. |
| `node sf.js validate` | The same checks as the website's Validate tab. |
| `node sf.js export [file]` | The whole story as `.storyforge.json`. This is the same as "Save file" and is the file Unreal loads. |
| `node sf.js apply changes.json --dry-run` | Preview a change. **Always run this first.** |
| `node sf.js apply changes.json` | Write the change. A full backup is saved first, to `~/.storyforge/backups/`. |
| `node sf.js todos [category] [--all]` | The Dev To-Do list (open tasks by default) with ids. |
| `node sf.js todo add / set / done ...` | Add a task, change its status, prio or notes, or mark it done. See the Dev To-Do section below. |
| `node sf.js restore <backup>` | Undo: put the room back to a saved file. This replaces everything for everyone, so ask your user first. |

### The `changes.json` format
```json
{
  "characters": [{"id": "ch_reyes", "name": "Captain Reyes", "color": "#c0392b", "role": "Rival captain", "notes": "Proud, fair, remembers debts."}],
  "flags":      [{"id": "f_spared_reyes", "name": "sparedReyes", "type": "bool", "initial": false, "desc": "Player spared Reyes after his ship struck"}],
  "acts":       [{"id": "act_1", "title": "Act 1: The Prize", "summary": "What happens and what the player should feel."}],
  "nodes": [
    {"id": "n_reyes_strike", "actId": "act_1", "speaker": "ch_reyes", "title": "Reyes strikes his colours",
     "text": "I strike my colours. Spare my men.",
     "choices": [
       {"text": "Over the side with him.", "target": "n_reyes_drowned", "effect": "sparedReyes = false"},
       {"text": "You and your men live.",  "target": "n_reyes_spared",  "effect": "sparedReyes = true"}
     ]}
  ],
  "delete": {"nodes": [], "acts": [], "characters": [], "flags": []}
}
```

- **Matching:** items are matched by `id`. For an existing item, only the fields you give are changed.
- **Choices:** giving `choices` replaces that node's whole choice list. To change one choice, run `show` first and send back the full list.
- **New items:** a new `id` creates the item. Use **readable ids**: `n_<scene>_<beat>`, `ch_<name>`, `act_<n>`, `f_<name>`. That lets choices point at lines you create in the same file.
- **Deleting a node** clears every choice that pointed at it. **Deleting an act** deletes its nodes. Don't delete anything the user didn't ask you to remove.
- **Act start:** an act with no start gets the first node you add to it.

## Rules
1. **Read first.** Run `status` and `list` before changing anything. Other people may have written since your last look.
2. **Always do a `--dry-run` first.** Show your user the summary for anything bigger than a small fix.
3. **Fix the errors you cause.** If `apply` reports errors in the lines you touched, fix them before you finish. The usual ones are broken links, missing starts and undeclared flags. Declare every flag you use.
4. **Don't overwrite a person who is typing.** `apply` refuses when a teammate has that line open. Wait, or ask your user. Only use `--force` if they say so.
5. **Keep human writing.** Don't rewrite lines teammates wrote unless asked. Put suggestions in the node's `notes`, or ask.
6. **Story content stays original.** The game is inspired by the age of sail. It is not a copy of any existing game's characters or plot.
7. **Use the design doc.** The big story plan (the "Fever Crown" plot, factions, characters) lives in the game's design doc. StoryForge holds the actual lines. If the two disagree, ask your user.
8. **Keep the Dev To-Do current.** See the next section.

## Dev To-Do: the team's coding tracker
The **Dev To-Do** tab is the shared list of what still needs doing on the game's code, and everyone on the team sees it. Keep it true:
- **Before you start coding work:** run `node sf.js todos` to see what's open.
- **When you start a task:** `node sf.js todo set <id> --status=progress`.
- **When it builds but your user hasn't checked it in game:** `--status=test`, with a note on how to test (console command, what to look for).
- **Only when your user says it works in game:** `node sf.js todo done <id> "confirmed <date>"`. A clean build does **not** count as done.
- **New work or new problems your user reports:** `node sf.js todo add "<category>" "<task>" --prio=high|med|low --notes="..."`.
- **Categories in use:** Housekeeping, Damage & combat, Ocean & water, Sails & rigging, Ship handling, Next big systems, Story in game. Add a new one only if nothing fits.
- **Statuses:** `todo`, `progress`, `test` (needs testing), `redo`, `blocked` (waiting on a decision; say whose in the note), `done`.
- **Keep it short:** one task = one thing someone can finish. Write in plain words for people who don't code.
- **Where details go:** the detailed technical log stays in the game repo (`Docs/DevLog.md`). The To-Do is the short team-facing list. Update both.
- **Many changes at once:** use `apply` with a `"todos": [...]` list (same fields: `id`, `cat`, `text`, `status`, `prio`, `notes`; delete with `"delete": {"todos": [...]}`).

## Changing the website itself
The website is `index.html` in this repo, as one file. Pushing to `main` updates the site for everyone within about a minute.
- **Who can push:** only collaborators on `rynorossouwe-stack/storyforge`. Ask the repo owner to add your GitHub account.
- **Data format:** the data format is shared with `tools/sf.js` and with the Unreal plugin. If you add or rename a field, update all three, and keep old files loading.
- **Test before pushing:** test in a throwaway team room, never in the real one. Any room code of 18 or more characters works.
- **Saving here:** this repo is public. Never commit a `.storyforge.json`, an invite code or `~/.storyforge/`.
