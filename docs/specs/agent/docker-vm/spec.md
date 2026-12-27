# Docker for the agent

## Purpose

An autonomous project whose local tests use Docker runs them on its Mac as an attended project
does, while its agent reaches no file of the Mac, no Docker of a person and no Docker of another
project. This is for whoever sets up and runs an autonomous Mac: they say in the profile what one
instance of the project needs, and `egon host install` sets up the rest.

The Mac has one Docker VM of egon for all its projects. In it each project has a Docker daemon of
its own, and the project's agent reaches that daemon and no other. A job prunes the VM every
night, so it never fills the disk. The local test stage itself (`up`, `uat`, `down`), and the
users, daemons and secrets of autonomous operation, are other capabilities.

## Requirements

### Requirement: The profile says what one instance needs

The profile key `instance` says that the project's `up` runs in Docker, and what one instance
needs there: `cpus`, `memory` and `disk`. Once one of the three has a value, the others default
to 1 CPU, `1GiB` and `10GiB`. `cpus` is a whole number from 1 to 64. `memory` and `disk` are a
whole number with the unit `MiB` or `GiB`, at least `256MiB` and `1GiB`. `instance` without any
value is no instance. `instance` needs `local` in `test_env`, and takes no other key. `egon
validate` refuses a profile that breaks one of these and names the key.

#### Scenario: One value

- **WHEN** the profile says `instance: { cpus: 2 }`
- **THEN** one instance needs 2 CPUs, 1 GiB of memory and 10 GiB of disk

#### Scenario: Named without a value

- **WHEN** the profile names `instance` with its three keys and gives none a value
- **THEN** the project has no instance, and its `up` needs no Docker

#### Scenario: Too small

- **WHEN** the profile says `instance: { memory: 100MiB }`
- **THEN** `egon validate` refuses it and names `instance.memory` with the least it takes

#### Scenario: Without the local stage

- **WHEN** the profile has `instance` and `test_env` does not name `local`
- **THEN** `egon validate` refuses it and names `instance`

#### Scenario: A key that is none

- **WHEN** `instance` has a key other than `cpus`, `memory` and `disk`
- **THEN** `egon validate` refuses it and names the key

### Requirement: Only a project with an instance gets Docker

`egon host install` reads `instance` from the profile on the project's base branch on origin. Only
for a project that has it does install set up anything of Docker; a project whose `up` runs as a
plain process costs the VM nothing. Install for a project that had an instance and no longer has
one takes its Docker away as `egon host absent` would.

#### Scenario: Local without an instance

- **WHEN** `egon host install --yes` runs for a project with `local` and no `instance`
- **THEN** no VM, no owner of a VM and no daemon is set up

#### Scenario: The instance was removed from the profile

- **WHEN** a project in the VM no longer has `instance` on its base branch, and
  `egon host install --yes` runs for it
- **THEN** its daemon in the VM, its socket and its record are gone

### Requirement: Install needs Homebrew's Lima and Docker CLI

For a project with `instance`, install needs `limactl`, `docker`, `docker-compose` and
`docker-buildx` from Homebrew, and counts no other copy of them. A missing one is named with the
`brew install` that brings it, as the Mac's other tools are.

#### Scenario: Lima is missing

- **WHEN** install runs for a project with `instance` and Homebrew has no `limactl`
- **THEN** the plan names it as missing, with `brew install lima`

### Requirement: One VM per Mac that mounts no file of the Mac

Install sets up, once per Mac, one VM for every project with `instance`: a Lima VM from Lima's
rootless Docker template, made without any mount. A container in it finds no file of the Mac. A
second project uses the same VM. The VM belongs to a hidden user of egon's, `_egon_vm`, with a
group of the same name, no login and a marker of egon; everything of the VM runs as that owner,
never as root, and nobody but the owner reads the VM's files. Install never touches a user or
group of that name without egon's marker, and finishes an owner that was only half made.

#### Scenario: The first project

- **WHEN** `egon host install --yes` ran for the Mac's first project with `instance`
- **THEN** the owner exists, hidden and marked, and the VM exists without a mount

#### Scenario: No file of the Mac

- **WHEN** the agent runs a container that lists `/Users` and `/var/egon`
- **THEN** it finds neither

#### Scenario: A second project

- **WHEN** install runs for a second project with `instance`
- **THEN** it uses the same VM and makes no second one

#### Scenario: The name is someone else's

- **WHEN** a user or group `_egon_vm` exists without egon's marker
- **THEN** install refuses and changes nothing

#### Scenario: Half an owner

- **WHEN** the owner's group exists with egon's marker and its user is missing
- **THEN** install makes the user and goes on

### Requirement: The VM is as large as its projects need

Install sizes the VM from every project of the Mac in it: memory 1 GiB plus the sum of the
projects' `memory`, disk 10 GiB plus the sum of their `disk`, and as many CPUs as the project
with the most needs. The disk only grows: a smaller sum leaves it as it is. Install refuses a VM
with more CPUs than the Mac has, or with more memory than the Mac has less 2 GiB, and names the
key to make smaller.

#### Scenario: One project with the defaults

- **WHEN** the only project in the VM has `instance: { cpus: 1 }`
- **THEN** the VM has 1 CPU, 2 GiB of memory and 20 GiB of disk

#### Scenario: A second project

- **WHEN** a second project with `instance: { cpus: 2, memory: 2GiB }` is installed
- **THEN** the VM has 2 CPUs, 4 GiB of memory and 30 GiB of disk

#### Scenario: A project leaves

- **WHEN** `egon host absent` removes one of two projects
- **THEN** the VM's CPUs and memory are those the other project needs, and its disk stays as
  large as it was

#### Scenario: Larger than the Mac

- **WHEN** the projects' instances add up to 16 CPUs or 16 GiB on a Mac with 8 CPUs and 16 GiB
- **THEN** install refuses, names `instance.cpus` or `instance.memory`, and makes no VM

### Requirement: A change of the VM restarts it, and the plan says so

When the VM's size or the set of its projects changes, install and absent stop the VM, change it
and start it again. The plan names the restart, the size before and after, and that the instances
that are up in the VM stop. Where the change fails, the VM is started again as it was. A release
that changes the service that keeps the VM running restarts the VM too, and the plan says so. A
VM that needs no change is kept and not restarted.

#### Scenario: The plan of a second project

- **WHEN** `egon host install` without `--yes` runs for a second project with `instance`
- **THEN** its plan has a line that the VM is restarted, with both sizes, the number of project
  sockets, and "the instances that are up in it stop"

#### Scenario: Nothing changed

- **WHEN** install runs again for a project whose instance is as it was
- **THEN** the VM is not stopped

#### Scenario: The change fails

- **WHEN** the change of the stopped VM fails
- **THEN** install fails, and the VM runs again as it was

### Requirement: The plan lists everything of the VM

Before install changes anything, its plan names every part it would make or keep for Docker: the
owner with its IDs, the VM with its template, "no mounts" and its size, the folders, the
project's record with its instance, the service that keeps the VM running, the project's daemon
with its socket, and the nightly prune with its time. What it would make is a step of the plan,
what it keeps a line under `Kept`. Install records per project its instance; the VM's size and
sockets come from all records. A record that cannot be read makes install and absent refuse and
name the file, because a VM sized without it would lose that project.

#### Scenario: The first plan

- **WHEN** `egon host install` runs for the Mac's first project with `instance: { cpus: 1 }`
- **THEN** the plan has a step for the owner `_egon_vm`, whose details say hidden and without
  login, and a step for the VM, whose details say "no mounts, 1 CPU, 2GiB memory, 20GiB disk"

#### Scenario: A record that is none

- **WHEN** a project's record of the VM cannot be read as one
- **THEN** install and absent refuse, name the file, and run nothing of the VM

### Requirement: The VM runs without anyone's login

A system service of egon's, `works.egon.vm`, starts the VM as its owner when the Mac starts and
keeps it running, without a login of any person. When the service is stopped, the VM gets two
minutes to shut down. Install waits until the VM takes a command before it sets up a project in
it, and tries again where a fresh VM's first boot drops the connection, for at most 15 minutes. A
service file of a newer release is kept as it is.

#### Scenario: Kept running

- **WHEN** install ran for a project with `instance`
- **THEN** `works.egon.vm` is loaded, runs as `_egon_vm`, and starts the VM in the foreground

#### Scenario: A VM that still boots

- **WHEN** the VM is reported running and does not take a command yet
- **THEN** install waits, and sets up the project's daemon once it does

#### Scenario: A newer release's service

- **WHEN** an older egon runs install on a Mac whose service file of the VM carries a higher
  level
- **THEN** the file stays, and the VM is not restarted for it

### Requirement: Each project has a rootless Docker daemon of its own

In the VM, every project with `instance` has a Linux user `egon-<project>` with a rootless Docker
daemon of its own, started whenever the VM boots. Images, containers, volumes and the build cache
are the project's own, and a container is root only inside the project's own user, not in the VM.
The user that Lima itself works as in the VM has no Docker daemon. Install keeps a project's
daemon only when it answers through the way the agent takes; run again, install sets the daemon
up again and changes nothing that is right.

#### Scenario: Two projects

- **WHEN** the agent of one project lists images, containers and volumes
- **THEN** it sees none of another project

#### Scenario: After a restart of the VM

- **WHEN** the VM was restarted
- **THEN** each project's daemon answers again without anyone's doing

#### Scenario: Set up, but silent

- **WHEN** the project's daemon does not answer through its way after its setup
- **THEN** install fails and says that the daemon does not answer

#### Scenario: Run again

- **WHEN** install runs again and the project's daemon answers
- **THEN** the plan keeps it, with "it answers; set up again, which changes nothing that is right"

### Requirement: Only the project's agent reaches its daemon

On the Mac, each project's daemon has one socket, in a folder of its own below egon's folder for
the VM. The folder belongs to the VM's owner and the project's group, and the socket in it can be
opened by that group, also after the VM made it anew at a restart. A person, another project's
agent and anyone outside the group are refused. In the VM, the socket's other end is root's, and
each connection goes on as the project's own Linux user: whatever a project puts in place of its
daemon's own socket, its way reaches only what that user may reach anyway.

#### Scenario: The agent

- **WHEN** the project's agent runs `docker info` with the project's socket
- **THEN** the project's daemon in egon's VM answers

#### Scenario: Someone else

- **WHEN** a person, or the agent of another project, tries the project's socket
- **THEN** it is refused with "permission denied"

#### Scenario: A link reaches no other daemon

- **WHEN** a container of one project replaces that project's daemon socket in the VM with a link
  to another project's socket, or to a socket of Lima's user
- **THEN** the project's own way ends there and reaches nothing of the other

### Requirement: Published ports stay on loopback

Each project's daemon binds a published port to `127.0.0.1` by default, whatever a Compose file
says. A port a container publishes answers on `127.0.0.1` of the Mac and on no other address of
it.

#### Scenario: A port without a host address

- **WHEN** the agent runs a container with a port published without a host address
- **THEN** the port answers on `127.0.0.1` of the Mac, and not on its LAN address

### Requirement: The build cache has a cap

Each project's daemon keeps a build cache of at most a quarter of its instance's `disk`, and at
least 256 MB, and removes older parts of it by itself.

#### Scenario: The default instance

- **WHEN** a project's instance has `10GiB` of disk
- **THEN** its daemon's build cache is capped at 2560 MB

### Requirement: The agent's commands get the project's daemon

In an autonomous project with `instance`, the sessions and the commands of the local stage (`up`,
`uat`, `down`) get `DOCKER_HOST` set to the project's socket; without `instance` they get none.
The profile cannot set `DOCKER_HOST` or `DOCKER_CONTEXT` through `env_pass`: both are the
core's. `DOCKER_CONFIG` is egon's own folder, not a person's: it holds no registry login and
names a credential helper that knows no registry, so pulls are anonymous, and it names the
folders where Docker finds the plugins `compose` and `buildx`, Homebrew's among them. Buildx
keeps its state in a folder in the agent's home (`BUILDX_CONFIG`), since the agent may only read
`DOCKER_CONFIG`.

#### Scenario: With an instance

- **WHEN** a profile command of the agent runs `docker info` and `docker compose version`
- **THEN** both answer, the first from the project's daemon in egon's VM

#### Scenario: Without an instance

- **WHEN** an autonomous project has `local` and no `instance`
- **THEN** its commands get no `DOCKER_HOST`

#### Scenario: A build

- **WHEN** the agent's `up` runs `docker compose up --build`
- **THEN** the image is built, and buildx wrote its state in the agent's home

#### Scenario: A registry login

- **WHEN** a command of the agent pulls an image
- **THEN** it pulls without a login, and no login of a person is reachable

### Requirement: The VM is pruned every night

A job of egon's, `works.egon.vm-night`, runs every night at 04:15 as the VM's owner, never as root
on the Mac. In the daemon of every recorded project it removes stopped containers, images without
a tag and every unused volume, named ones too. Unused images with a tag and the build cache go
only when less than a tenth of the VM's disk is free; nothing goes by age. It never removes a
running container or an image one uses. One run of it at a time works in the VM.

#### Scenario: Enough space

- **WHEN** the job runs with more than a tenth of the disk free, and a daemon holds an unused
  named volume, an image without a tag and an unused base image with a tag
- **THEN** the volume and the image without a tag are gone, and the base image stays

#### Scenario: Low on space

- **WHEN** the job runs with less than a tenth of the disk free
- **THEN** unused images and the build cache are gone too, and an image a running container uses
  stays

#### Scenario: No project recorded

- **WHEN** the job runs and no project is recorded
- **THEN** it prunes nothing and still writes its report, with nothing failed

### Requirement: The night writes a report

Every night's job writes a report that every user of the Mac can read: when it ran, the VM's disk
after the prune (total and free), and for which project which step failed (`containers`,
`images`, `volumes`, `build cache`, the prune as a whole, or `record`). Its output goes to a log
beside it. A night that fails altogether still writes a report, as failed for every project. A
project the job got no answer for counts as failed.

A project's record the job cannot read as one (a file `<name>.json` among the records that it
cannot read, that is not JSON, or that names no project) is a failure with the step `record`: for
the project `<name>` where that is a project's name, else for every project, as a night that
failed. The log names the file and why, and neither the report nor the log repeats anything of
the file's content. The other projects are still pruned, and the report is still written. The
report keeps its format: such a failure is an entry like any failed step, so a release from
before reads it too.

#### Scenario: A step fails

- **WHEN** removing volumes fails in one project's daemon
- **THEN** the report names that project with the step `volumes`, and the other projects are
  pruned

#### Scenario: The night itself fails

- **WHEN** the job ends with an error of its own
- **THEN** the report says that the night failed for every project

#### Scenario: A record that is no JSON

- **WHEN** the records are `o-r.json` and `x-y.json`, both readable, and `broken.json` with a
  text that is not JSON
- **THEN** the job runs the prune for `egon-o-r` and `egon-x-y`, the report's `failed` has
  `{ project: 'broken', step: 'record' }`, the log names the path of `broken.json`, and the job
  ends with 1

#### Scenario: A record without a project

- **WHEN** a record `p-q.json` is JSON and has no `project` that is a project's name
- **THEN** the report's `failed` has `{ project: 'p-q', step: 'record' }`, and no prune runs for
  a user of that record

#### Scenario: A file whose name is no project's

- **WHEN** a file `Not A Project.json` among the records is not JSON
- **THEN** the report's `failed` has `{ project: '*', step: 'record' }`, and the log names the
  file

#### Scenario: Only a record that cannot be read

- **WHEN** the only file among the records is one the job cannot read as a record
- **THEN** the job calls nothing in the VM, writes the report with that failure and `disk: null`,
  and ends with 1

#### Scenario: Nothing of the content

- **WHEN** a record's whole text is `do-not-repeat-me`, which is not JSON
- **THEN** neither the report nor the log holds that text

#### Scenario: The format stays

- **WHEN** a report with the entry `{ project: 'broken', step: 'record' }` is read
- **THEN** its `format` is 1, `parseVmStatus` returns the entry, `vmNews` for the project
  `broken` returns the failed step `record`, and `vmNews` for another project returns nothing
  for it

### Requirement: The run tells a project of its night once

The run of a project in the VM reads each new report once. Where the prune failed for this
project, or the night failed altogether, or less than a tenth of the disk is free, it sends one
notice over the project's channels: the failed steps with the path of the log, and the free
share with the way to more disk (a larger `instance.disk`, then `egon host install --yes`). A
report without either sends nothing, and the same report is never told twice. A project without
a daemon in the VM hears nothing of the night.

#### Scenario: A failure

- **WHEN** the night's report names a failed step for this project
- **THEN** the run sends one notice with the step and the log's path, and none at its next start
  for the same report

#### Scenario: A quiet night

- **WHEN** the report names no failure for this project and the disk is not low
- **THEN** no notice is sent

#### Scenario: Another project's failure

- **WHEN** the report names a failed step for another project only
- **THEN** this project's run sends no notice for it

### Requirement: doctor checks the project's Docker

`egon doctor` in an autonomous project with `local` reports, under the test stages:

| What it finds                                                  | Level   | What it says                                                                          |
| -------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| no `instance` in the profile                                   | ok      | `up` runs as a plain process, without Docker                                          |
| launchd does not have the VM's service                         | error   | how to load it, and `egon host install --yes` for a VM never set up                   |
| launchd has the service, and it is not running                 | error   | its state as launchd names it, and the command that starts it                         |
| the service runs, and the project's socket is not there        | error   | the VM still starts, or the project is not set up in it; `egon host install --yes`    |
| the daemon does not answer the agent                           | error   | Docker's last line; `egon host install --yes` sets it up again                        |
| the daemon answers the agent                                   | ok      | the Docker version and the instance's CPUs, memory and disk                           |
| the VM mounts a file of the Mac                                | error   | each mount point with its type; the VM was changed outside egon, and how to go on     |
| the VM mounts no file of the Mac                               | ok      | so, in one line together with the free share                                          |
| now less than a tenth of the disk free                         | warning | the free share now; a larger `instance.disk`, then install                            |
| the VM could not be asked                                      | warning | the first line of why; the mounts are not checked, the disk is the last report's      |
| not asked, the last report: less than a tenth of the disk free | warning | the free share, when the prune ran and how many hours ago                             |
| not asked, and no report or none with the disk                 | ok      | the free space is not known                                                           |
| the last report: the prune failed for this project             | warning | the failed steps, and the log that has the output                                     |
| no night's report yet                                          | ok      | the nightly prune has not run yet                                                     |

It asks launchd for the service `works.egon.vm` with `launchctl print`, as the user doctor runs
as, without sudo. An end other than 0 means launchd does not have the service. A state other
than `running` is an error; where the answer names no state, doctor reports nothing for the
service and goes on to the socket. The service's errors end the Docker checks there, and so does
a missing socket or a daemon that does not answer.

It asks the VM once, as the agent, through the project's socket: one container of the image
`busybox`, without a network, removed when it ends, with the VM's root mounted read-only. The
container prints the mounts it sees and the total and free space of the filesystem below `/home`
of the VM, which the night measures too. A mount below the VM's root with the type `virtiofs`,
`9p` or `fuse.sshfs` is a file of the Mac. Less than a tenth free is the same threshold as the
night's. The VM could not be asked where the container does not end with 0 within a minute, or
its output names no mount of the VM's root or no two numbers for the disk; doctor never takes
such an answer as "no mount".

A failed prune of the last night is reported on its own, whatever the disk says.

#### Scenario: launchd does not have the service

- **WHEN** the profile has `instance` and `launchctl print system/works.egon.vm` ends with 113
- **THEN** `egon doctor` reports an error whose fix names
  `sudo launchctl bootstrap system /Library/LaunchDaemons/works.egon.vm.plist` and
  `egon host install --yes`, and asks Docker nothing

#### Scenario: The service is not running

- **WHEN** launchd answers for the service with a state other than `running`, and the
  project's socket is there
- **THEN** `egon doctor` reports an error that names the state and
  `sudo launchctl kickstart system/works.egon.vm`, and asks Docker nothing

#### Scenario: Running without the socket

- **WHEN** launchd says the service is running and the project's socket is not there
- **THEN** `egon doctor` reports an error that names the socket and `egon host install --yes`,
  and does not say that the VM is stopped

#### Scenario: launchd's answer names no state

- **WHEN** `launchctl print` ends with 0 and its output has no line with a state, and the
  daemon answers the agent
- **THEN** `egon doctor` reports no finding for the service and goes on with the daemon

#### Scenario: A mount of the Mac

- **WHEN** the container's output lists a mount of the type `virtiofs` at `/Users/someone`
  below the VM's root
- **THEN** `egon doctor` reports an error that names `/Users/someone` and `virtiofs`

#### Scenario: A disk that filled today

- **WHEN** the container reports 5 % of the disk free, and the last night's report says 40 %
- **THEN** `egon doctor` reports a warning with 5 %, which names a larger `instance.disk` and
  install, and no line with 40 %

#### Scenario: All well

- **WHEN** the service runs, the daemon answers the agent, the container lists no mount of the
  Mac and 40 % free, and the last report has nothing failed for this project
- **THEN** `egon doctor` reports no error and no warning for Docker, and one line says that the
  VM mounts no file of the Mac and has 40 % of its disk free

#### Scenario: The VM cannot be asked, and the report is low

- **WHEN** the container ends with 125 and "pull access denied", and a report written 30 hours
  ago says 5 % free
- **THEN** `egon doctor` reports no error; one warning has Docker's line and says that the
  mounts are not checked, and one names 5 %, the time of the prune and 30 hours

#### Scenario: An answer without the VM's root

- **WHEN** the container ends with 0 and its output lists no mount of the VM's root
- **THEN** `egon doctor` warns that the VM could not be asked, and does not say that it mounts
  no file of the Mac

#### Scenario: A failed prune beside a full disk

- **WHEN** the container reports 5 % free and the last report names a failed step for this
  project
- **THEN** `egon doctor` reports two warnings, one for each

### Requirement: host list shows the VM and its night

`egon host list` has, where the Mac has a VM, the heading `Docker VM` with its facts one per
line: whether its service is loaded, which projects it is sized for, its size, and the last
night's prune with its time, `ok` or the projects and steps that failed, and the share of the
disk that is free. Before the first night it says "no nightly prune yet". A Mac without the VM
has no such heading.

#### Scenario: After a quiet night

- **WHEN** the VM serves one project and the last night failed nowhere
- **THEN** `egon host list` names, below the heading `Docker VM`, the project, the VM's size,
  "last prune … UTC: ok" and the free share, each on a line of its own

### Requirement: absent takes a project out, and the VM with the last one

`egon host absent` of a project in the VM removes its Linux user with its daemon, images, volumes
and build cache, its record and its socket folder, starting the VM first where it is stopped.
While other projects stay, the VM is restarted with the CPUs and memory they need. With the last
project the VM goes: both services, the VM with everything in it, its owner's processes, user
and group, and egon's folder of the VM. A service file, user or group without egon's marker is
left, and absent refuses for a service file that carries none. A project without anything in the
VM leaves the VM untouched.

#### Scenario: One of two

- **WHEN** `egon host absent --yes` runs for one of two projects in the VM
- **THEN** that project's user in the VM, its record and its socket folder are gone, and the VM,
  its owner and the other project's socket are there

#### Scenario: The last one

- **WHEN** `egon host absent --yes` runs for the only project in the VM
- **THEN** the VM, its two services, its owner and egon's folder of the VM are gone

#### Scenario: A project without Docker

- **WHEN** `egon host absent` runs for a project that never had an instance
- **THEN** its plan names nothing of the VM

### Requirement: vm and vm-night are no project names

`egon host install` refuses to name a project `vm` or `vm-night`: the names are those of egon's
own services of the VM, and install says to pick another with `--name`.

#### Scenario: A project called vm

- **WHEN** install would name a project `vm`
- **THEN** it refuses and names `--name`
