---
# Values of this machine for egon (ADR-003 2.2). Not in git: /egon:setup puts
# this file into .git/info/exclude. It may only tighten the profile, never loosen it.
operation: attended            # attended here; autonomous only in the core's settings, which sudo egon host install writes (ADR-010)
# instance: studio             # this checkout's name among the egons on the repository; default: your GitHub login, or autonomous (ADR-013)
# take: all                    # which FRs egon run takes by itself: mine (yours and nobody's, the default here) or all (ADR-013)
# language: de                 # what the core says to you; default: the profile's language
# claude_token: keychain       # the long-lived token from `claude setup-token`: egon secret claude-token notes it here; or file:<absolute path> (ADR-010)
# claude_token_created: YYYY-MM-DD  # when it was made, so egon warns before it expires; egon secret claude-token notes it
# permission_mode: dontAsk     # only stricter than the profile
# app_id: "123456"             # the GitHub App, with identity: app (ADR-006)
# app_key: keychain            # its key: egon app-key import <file>; or file:<absolute path> of the PEM
notify_repeat: 60              # minutes between reminders: an open question, an FR that waits for you, a halted queue
watch: true                    # run waits for the next thing to do; false: it ends (egon run --once too)
channels:
  local: {}                    # the page on 127.0.0.1; notify: auto | terminal-notifier | terminal | osascript | off
  # telegram:                  # one bot per repository and machine; token in the Keychain
  #   user_id: "123456789"     # the one person whose answers count: egon telegram link
  #   chat_id: "-100123…"      # a group instead (ADR-008): everything goes there
  #   people:                  # with chat_id: who may answer, name: user ID
  #     boris: "123456789"
  #   bot: my_repo_bot
  #   token: file:/var/egon/…  # instead of the Keychain (ADR-010)
---
