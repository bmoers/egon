# The local page

## Purpose

The local page is the channel `local`: a small page egon serves on the person's own machine
while `egon run` runs. It shows the person at the computer how the run stands, FR by FR, what
it said, and what it waits for, and it takes the answer to an open question.

The page is a display. Besides the answer to a question and the button that makes a watching
run look again, it writes nothing back: it approves, merges and decides nothing.

## Requirements

### Requirement: The page lives as long as the run

With `channels.local` in the local settings, `egon run` serves the page from its start to its
end, on `127.0.0.1` only. The port is a free one per run, or the one `channels.local.port`
names. At its start the run prints the page's address in the terminal and opens it once in the
browser. A request whose Host is not `127.0.0.1` or `localhost` with the page's port is
refused. Without `channels.local` there is no page.

#### Scenario: A run starts

- **WHEN** `egon run` starts with `channels.local` set and no port named
- **THEN** the terminal has a line `local page:` with an address on `127.0.0.1` and a free port
- **AND** the browser opens that address

#### Scenario: The run ends

- **WHEN** the run ends
- **THEN** the page answers no more

#### Scenario: Another host name

- **WHEN** a request names another Host than the page's own
- **THEN** it is refused and shows nothing of the run

### Requirement: Only who has the key of the run sees the page

The address the run prints holds a random key of this run. Opened with the key, the page gives
the browser a cookie and leads on to the address without the key. Every page and every form
needs the cookie afterwards. Without it, the answer is a hint page that says to open the link
from the terminal of `egon run`, and nothing of the run. The run prints the address with the key
again with every question it asks. The key is in no file of the run state, no log, no
notification and no argument of a process. The page's style, fonts, icons and script go out
without the cookie; nothing of the run is in them. An address the page does not know shows a
"404" page with a way back.

#### Scenario: With the key

- **WHEN** a person opens the address from the terminal
- **THEN** the browser lands on the page without the key in its address, and sees the run

#### Scenario: Without the cookie

- **WHEN** someone opens the page's address without the cookie, or with a wrong key
- **THEN** they get the hint page and no FR, question or notice

### Requirement: The page speaks English

The page is in English, whatever `language` says: its labels, the notices' lines and next steps,
and its times, which are local times of day, with the date when they are not of today. Text
from an FR, a session or a check is shown as it is.

#### Scenario: A person with German as their language

- **WHEN** the local settings say `language: de`
- **THEN** the page is marked as English and its labels and notices are English

### Requirement: Nothing on the page is markup of someone else

Every value on the page is escaped: titles, questions, contexts, options, answers, failure
messages, stop reasons, notices, names of instances. The page loads nothing from another
address and has no inline script or style. Links to GitHub open in one tab of their own, the
same for every link, so the page stays open.

#### Scenario: Markup in a session's text

- **WHEN** a question, a notice's line or the `needed` of a stop holds `<script>` or `"`
- **THEN** the page has them only escaped

### Requirement: The head of the page says how the run stands

The head names the repository, says whether the run works, watches or is halted, shows the
last result of `verify` on the base with the branch, the commit as a link and "Passing" or
"Failing" (or that it has not run yet), and counts the open questions. A halted queue shows a
banner with since when, the reason, the commands that re-run failed checks where there are
some, and that `egon resume` goes on. A watching run shows a banner with since when, what it
waits for and when it looks at GitHub next. A halt wins over watching. The foot names egon's
version, the page's address and when the run started.

#### Scenario: Watching

- **WHEN** the run pauses between two looks
- **THEN** the banner says "Watching since" with the time, why, and the time of the next look

#### Scenario: Halted

- **WHEN** the queue is halted after red checks on the merge commit
- **THEN** the banner says "Halted since" with the reason and the commands that re-run the jobs
- **AND** no watch banner shows

### Requirement: Every FR in work has a card

Under "In progress" the page shows one card for each FR that has run state in this checkout and
is not complete. A card has the FR's ID, its area if it has one, its status with a label and an
icon, its title if the run state has it, its stages, the fix round ("No fix round yet", or
"Fix round 1 of 2"), a link to its pull request or "No pull request yet", and its tokens without
cache reads, its cache reads, its cost and its duration. Without such an FR the section says
that nothing is in progress.

#### Scenario: An FR in review

- **WHEN** an FR is in its review, with a pull request
- **THEN** its card shows the ID, the title, the status, the stages with Review as the current
  one, and a link "Pull request #<n>"

#### Scenario: A finished FR

- **WHEN** an FR is complete
- **THEN** it has no card

### Requirement: The ID of an FR links its file

Where the run state has the FR's path and the repository is on GitHub, the ID on the FR's card
and on a question about the FR is a link to the FR's file on GitHub, at the base commit the FR
started from: the text egon builds, as the person wrote it, also after the FR moved to another
folder. Without the path, or without a repository on GitHub, the ID is plain text.

#### Scenario: A link

- **WHEN** an FR was reserved from `docs/features/ready/0001-a.md` at the base commit `abc…` of
  `https://github.com/o/r`
- **THEN** the ID on its card links `https://github.com/o/r/blob/abc…/docs/features/ready/0001-a.md`
- **AND** an open question about the FR has the same link

#### Scenario: No path

- **WHEN** the run state of an FR has no path, or origin is not on GitHub
- **THEN** the ID is text without a link

### Requirement: The stages never go back

A card shows the stages Build, Review and Deploy: those passed as done, the one the FR is in as
current, and as failed when the FR is `Failed` there. Each state has a label for a screen
reader, not a colour alone. Once an FR has a fix round, Build stays done and Review is the
current stage, while the fix is built and while it is reviewed again, and the stage's label
names the round: "Review, fix round 1 of 2". An FR that fails during a fix round shows Review as
the failed stage.

#### Scenario: A fix round, building

- **WHEN** an FR is in fix round 1 of 2 and a build session runs
- **THEN** Build is done, "Review, fix round 1 of 2" is current, Deploy is not reached

#### Scenario: A fix round, reviewing

- **WHEN** the same FR is reviewed again
- **THEN** the stages show the same

#### Scenario: Failed in a fix round

- **WHEN** an FR in fix round 1 is `Failed` while the fix is built
- **THEN** Review is the failed stage

#### Scenario: No fix round

- **WHEN** an FR builds for the first time
- **THEN** Build is current and Review is not reached

### Requirement: A Failed FR says why and how to go on

The card of an FR that is `Failed` shows since when, the failure's message as preformatted
text, and the next step: to fix the cause and run `egon resume <id>`, or, where the FR's branch
on origin is gone or someone else's, the command that lets the FR go here.

#### Scenario: Failed

- **WHEN** an FR is `Failed` with a message
- **THEN** its card shows "Failed since" with the time, the message, and "Next step" with the
  command

### Requirement: A blocked FR shows its next step

The card of a blocked FR whose run state has the stop shows, as long as the FR waits: "Stopped
by condition <n>", what a person has to do as the next step, and a link to the blocking pull
request. A blocked FR whose run state has no stop, from an earlier release, shows its status
only.

#### Scenario: With a stop

- **WHEN** an FR was blocked by condition 6 with "A person splits the FR."
- **THEN** its card shows "Stopped by condition 6", "A person splits the FR." as the next step,
  and a link to the blocking pull request

#### Scenario: Without a stop

- **WHEN** the run state of a blocked FR has no stop
- **THEN** its card has no such block

### Requirement: The card shows the running session and its last steps

While a session of an FR runs, its card names the session's kind, its model and effort where
the FR's profile can be read, since when it runs, and the command that follows it in a terminal,
`egon watch <id>`. Below, it shows the session's last steps as preformatted text: the last 8
steps `egon watch` prints, in the same words, oldest first. A step is a text of the session, a
tool call, a tool result that reported an error, or the session's start or end. Thinking, tool
results without an error and the output of commands add no step. Only the last 64 KiB of the
session's log are read. A session without a step shows no block.

#### Scenario: Twelve steps

- **WHEN** the running session's log has 12 texts and tool calls
- **THEN** the card shows the last 8, the newest last

#### Scenario: A tool result

- **WHEN** the log has a thinking block, a tool result and a tool result with an error
- **THEN** only the error adds a step

#### Scenario: A long log

- **WHEN** the log has 200 KiB
- **THEN** the steps are those of its end

#### Scenario: No session

- **WHEN** no session of the FR runs
- **THEN** the card has no session lines and no block of steps

#### Scenario: A description

- **WHEN** the session's last command has the description "Run the tests of the parser"
- **THEN** the card shows these words and not the command

### Requirement: Preformatted text wraps

Every block of preformatted text on the page wraps and keeps its line breaks: the context of a
question, the last steps of a session, the commands a halt names and the message of a `Failed`
FR. A long line does not make the page or the block scroll sideways, on a phone's width either.
In running text from the core (a next step, a notice's line, the reason of a halt), a long word
with `/` may break after each `/`.

#### Scenario: One long line

- **WHEN** the context of a question is one line of 400 characters without a space, on a screen
  375 px wide
- **THEN** neither the page nor the block scrolls sideways

#### Scenario: Line breaks

- **WHEN** a context has several lines
- **THEN** each starts on a line of its own

### Requirement: An open question has an answer form

Under "Open questions" the page shows each question of this run: open ones first, the soonest
deadline first, then the closed ones. An open question shows the FR, its stage, the deadline
with the time left, the question's text, its context (open when it has at most 12 lines, else
folded), one choice per option where the session gave options, a field for an answer in the
person's own words, and the button "Send answer". The form works without the page's script.
With an open question, the page's title and its icon in the browser's tab say so.

#### Scenario: A question with options

- **WHEN** a session asked with the options `10`, `20` and `50`
- **THEN** the question's card has three choices, a text field and "Send answer"

#### Scenario: A long context

- **WHEN** the context has 30 lines
- **THEN** it is folded, and its summary says "30 lines"

#### Scenario: No question

- **WHEN** no question is open
- **THEN** the section says "No open questions"

### Requirement: An answer counts once, from the page itself

An answer from the page counts only for a question that is open, and only once. Text in the
field wins over a chosen option. An answer has 1 to 4000 characters. The page takes it only
with the cookie, from a form of the page itself, with the value every form of this run carries;
anything else is refused and changes nothing. The answer's sender is the local user. After the
answer, the question shows as "Answered" with the answer and its time; a question answered over
another channel shows as answered there, without the text; a question past its deadline shows
as "Expired", without a form, with what happens to the FR and how to go on.

#### Scenario: Answered on the page

- **WHEN** a person chooses `20` and sends the form
- **THEN** the run gets `20` as the answer, and the question shows as answered with `20`

#### Scenario: Text and option

- **WHEN** a person chooses an option and also writes text
- **THEN** the text is the answer

#### Scenario: A second answer

- **WHEN** a form for a question that is answered is sent again
- **THEN** it is refused, and the first answer stands

#### Scenario: A form from elsewhere

- **WHEN** an answer comes without the cookie, from another origin, or without the form's value
- **THEN** it is refused, and the question stays open

#### Scenario: Answered in another channel

- **WHEN** the question was answered over Telegram
- **THEN** the page shows it as answered in `telegram`, without a form

#### Scenario: Past the deadline

- **WHEN** the deadline of a question has passed
- **THEN** it shows as expired, has no form and does not count as open

### Requirement: Look again now

While the run watches and the queue is not halted, the watch banner and every card of an FR
that waits for approval have a button "Look again now". It ends the run's pause between two
looks: the run looks at GitHub again at once, as after a full pause. It approves, merges and
answers nothing. Several presses within 10 seconds make one look. The button is guarded like an
answer and works without the page's script. A run that does not watch (`egon run --once`, or
`watch: false`) has no such button, and a request for a look is refused.

#### Scenario: After an approval

- **WHEN** an FR waits for approval, the run pauses, and a person presses "Look again now"
- **THEN** the pause ends within a second and the run looks at GitHub again

#### Scenario: Twice

- **WHEN** the button is pressed twice within 10 seconds
- **THEN** the run looks once

#### Scenario: Not watching

- **WHEN** the run was started with `--once`
- **THEN** the page has no such button, and a request for a look is refused

#### Scenario: A request from elsewhere

- **WHEN** the request comes without the cookie, from another origin, or without the form's
  value
- **THEN** it is refused, and the pause goes on

#### Scenario: Where the button is

- **WHEN** the run watches, one FR waits for approval and another is running
- **THEN** the button is in the watch banner and on the waiting FR's card, and not on the other

### Requirement: The page lists the notices of this run and of earlier runs

Under "Notices" the page lists what the run said, newest first, at most 50: the notices of this
run, and below them the last notices of earlier runs of this checkout, as far as they were
recorded, so that the page says after a restart why the last run ended. A notice shows its kind
with a label and an icon, the FR's ID, its line, its next step where it has one, its link where
it has one, and its time. A link is named, never shown as an address: a pull request by its
number, the FR's file as "FR <id> on GitHub", anything else by its host. An address on GitHub
within a notice's text becomes such a link; any other address stays text. A recorded notice of
a kind this release does not know shows like an info. A record that cannot be read is left out,
and the page starts all the same. Other records of the run than notices do not appear.

#### Scenario: After a restart

- **WHEN** an earlier run said that FR 0004 stopped, with a next step and a link to its pull
  request, and a new run starts
- **THEN** the page shows that notice with its time, line, next step and "Pull request #<n>"

#### Scenario: A notice without a next step

- **WHEN** a recorded notice has no next step
- **THEN** it shows without the label "Next step"

#### Scenario: Sixty notices

- **WHEN** earlier runs recorded 60 notices
- **THEN** the page shows 50, the newest on top

#### Scenario: A broken record

- **WHEN** one line of the record of events is not readable
- **THEN** the page starts, and the readable notices appear

#### Scenario: A new notice

- **WHEN** the run sends a notice
- **THEN** it is on top of the list

### Requirement: Settled notices fold away

A notice is settled once a newer notice exists for the same FR, or, for a notice without an FR,
once a newer notice without an FR exists. The notices that are not settled show in the list,
newest first; the two kinds that wait for a person, a question and "Needs approval", stand out
there. The settled ones follow in a folded block "Earlier (n)", closed, newest first, and never
stand out. Without a settled notice there is no such block.

#### Scenario: Approved and merged

- **WHEN** FR 0004 had "Needs approval" and then "Merged"
- **THEN** only "Merged" is in the list; "Needs approval" is under "Earlier (1)" and does not
  stand out

#### Scenario: Two FRs

- **WHEN** two FRs have notices
- **THEN** the newest notice of each is in the list

#### Scenario: Without an FR

- **WHEN** two notices have no FR
- **THEN** only the newer one is in the list

#### Scenario: Nothing settled

- **WHEN** every notice is the newest of its FR
- **THEN** the page has no "Earlier"

### Requirement: FRs reserved elsewhere are listed

Where the run saw FRs reserved on origin that have no run state in this checkout, the page lists
them under "Built elsewhere", with their number: each with its ID as text, "Built by <instance>"
or "Built by someone unknown", since when it is reserved where the reservation says so, and when
the run last saw it on origin. A reservation under this instance's own name whose run state is
missing here says that instead. Without such an FR, or before a run looked, the section is not
there. The page puts no mark on a reservation left behind; the notice says it.

#### Scenario: Someone else's

- **WHEN** the run saw `fr/0015` reserved by `mona`
- **THEN** the page has "Built elsewhere" with FR 0015, "Built by mona", the reservation's time
  and the time the run saw it

#### Scenario: None

- **WHEN** every FR branch on origin is open in this checkout
- **THEN** the page has no such section

### Requirement: The page keeps itself current

The page's script asks every 5 seconds whether something changed, and reloads the page when a
notice came, a question was opened or closed, or the run moved on: an FR's stage, status, fix
round, sessions or pull request, the last steps of the running session, the halt, the next
look, `verify` on the base, the FRs reserved elsewhere. It keeps the tab's title and icon in
step with the number of open questions. It never reloads while an answer is being written or an
option is chosen. The notices of earlier runs loaded at the start are no change. Without the
script the page works the same and shows the state of the moment it was loaded.

#### Scenario: From build to review

- **WHEN** an FR moves from build to review and no notice is sent
- **THEN** the open page shows the review within a few seconds

#### Scenario: While writing

- **WHEN** a person has text in an answer field and a notice comes
- **THEN** the page does not reload

#### Scenario: A start with earlier notices

- **WHEN** a run starts and loads the notices of earlier runs
- **THEN** the page does not reload because of them

### Requirement: A notice said again shows once on the page

On the local page a repeat takes the place of the notice it repeats and of the repeats before
it: a state said several times is one notice in the list, with the newest repeat's time, line
and next step. What it replaced is neither in the list nor under "Earlier". This holds for the
notices of this run and for the recorded ones of earlier runs, so repeats never push other
notices out of the 50 the page shows.

#### Scenario: Two repeats

- **WHEN** the run said that FR 0004 needs approval and repeated it twice
- **THEN** the page's notices have one "Needs approval" for FR 0004, with the line of the
  second repeat, and no "Earlier"

#### Scenario: Then merged

- **WHEN** FR 0004 is merged after that
- **THEN** "Merged" is in the list and "Earlier (1)" holds the one "Needs approval"

#### Scenario: An earlier run that repeated for days

- **WHEN** an earlier run recorded ten notices about other FRs, then a notice that FR 0004
  needs approval and 60 repeats of it, and a new run starts
- **THEN** the page shows FR 0004's state once and the ten other notices

### Requirement: The page says what the run is doing

While the run works, the head of the local page says what it is doing, since when, and for which
FR where there is one, in the words of the run's activity. The card of that FR says the same
where no session of it runs. While the run pauses or the queue is halted, the page shows neither
and says what it says today. The page brings itself up to date when the activity changes, as it
does for a stage. A check's name or any other text that is not egon's is shown as text, never as
markup.

#### Scenario: verify on main

- **WHEN** no FR is in work and the run checks `main` at commit `2eec98a`
- **THEN** the page's head says that `verify` runs on `main` at `2eec98a`, and since when

#### Scenario: An FR waits for its checks

- **WHEN** the run waits for the checks of FR 0001's pull request
- **THEN** the head and the card of FR 0001 say so, and name the checks still open

#### Scenario: It ends

- **WHEN** that wait is over and the run pauses
- **THEN** the page shows why it watches and no activity

#### Scenario: Markup

- **WHEN** a check is named `<b>ci</b>`
- **THEN** the page shows that name as text
