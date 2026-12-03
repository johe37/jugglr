# Local pipelines

Run a repo's GitLab CI pipeline on your machine before you push, in the web app and the
desktop app. jugglr uses [glci](https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci): it reads
`.gitlab-ci.yml` and runs each job in the official GitLab Runner, in Docker or Podman.

## Setup

jugglr needs glci from `main`, at least "Merge branch 'fix/include-followups-336-337' into
'main'" (`066bd111d48b07440c691d41b1efb9ac85c452ea`). The latest release, v0.8.0, is too old:
jobs in some images fail when glci installs its docker wrapper. glci's `install.sh` installs
that release, so do not use it until a newer release is out.

Install the latest commit on `main` on the machine the hub runs on. glci's
`install-bleeding.sh` does that. It needs Go 1.25.7 or later, Git, and a running `docker`
command:

```sh
curl -fsSL https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci/-/raw/main/install-bleeding.sh \
  | GOBIN="$HOME/.local/bin" bash
```

Without Go, or with Podman and no `docker` command, build the same commit in a container. Stamp
the commit into the binary, as the script does: glci uses it to find the container image that
matches the binary.

```sh
SHA=$(git ls-remote https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci.git refs/heads/main | cut -f1)
mkdir -p ~/.local/bin
podman run --rm -v "$HOME/.local/bin:/out:Z" -e GOBIN=/out -e CGO_ENABLED=0 docker.io/library/golang:1.25 \
  go install -ldflags "-X gitlab.com/gitlab-org/ci-cd/runner-tools/glci/pkg/version.Commit=$SHA" \
  "gitlab.com/gitlab-org/ci-cd/runner-tools/glci/cmd/glci@$SHA"
```

Run the same command again to update. `glci version` shows the commit. The glci daemon starts
again with the new version on the next run.

jugglr finds glci in `PATH`, `~/.local/bin`, `~/go/bin` and `/usr/local/bin`. glci needs a
running container engine, Docker or Podman. **Check setup** in the Pipelines tab runs
`glci doctor` and shows what is missing.

### Rootless Podman

Start the Podman API socket. glci talks to Podman through it:

```sh
systemctl --user enable --now podman.socket
```

Rootless Podman gives a container the `pasta` network by default. glci connects its
containers to its own network, `glci-bus`, and Podman cannot do that with `pasta`. The run
then fails with `connecting mock to network glci-bus: Error: "pasta" is not supported`. Make
`bridge` the default in `~/.config/containers/containers.conf`:

```toml
[containers]
netns = "bridge"
```

The Podman service reads this file only when it starts. Restart it, remove the container
that has the old network, and stop the glci daemon so it starts again on the next run:

```sh
systemctl --user restart podman.service podman.socket
podman rm -f $(podman ps -aq --filter name=mock)
glci daemon stop
```

Without Docker, glci prints `Docker not available; using Podman` on each run. To silence it,
add this to `.glciconfig.toml` (`glci config --help` shows where glci reads its config):

```toml
[docker]
engine = "podman"
```

Jobs that build container images need Docker-in-Docker or privileged containers, which
rootless Podman does not give without more setup. Test the setup with a plain job first.

## Running a pipeline

Every workspace has a **Pipelines** tab in its side panel. Without a `.gitlab-ci.yml` at the repo's
root, the tab says so. **Validate** checks the CI config on disk with `glci lint` and shows what
is wrong, without running anything.
**Run pipeline** opens a form in a tab, like the Run pipeline page in GitLab:

- **Pipeline**: the kind of pipeline. **Push** is the pipeline that pushing `HEAD` would make.
  **Branch**, **Merge request** (with source and target branch), **Tag** and **Environment**
  set the variables that GitLab sets for that kind, so `rules:` decide as GitLab would.
  **Context preset** picks a `[contexts]` entry of `.glciconfig.toml`.
- **Pipeline preset**: a `[pipelines]` entry of `.glciconfig.toml`, when there are any.
- **Variables** and **Inputs**: CI/CD variables and `spec: inputs` values for this run. They
  are not saved. A variable of type **File** works as in GitLab: the job gets a file with the
  content, and the variable holds the file's path.
- **Include uncommitted changes** (on by default) runs the working tree as it is. Off runs the
  last commit.
- **Run manual jobs** starts the `when: manual` jobs too. **Simulate** echoes the commands
  instead of running them.

Below the form, the jobs that the pipeline would have show by stage. They change as you change
the form. A pipeline that the workflow rules reject, or an invalid config, shows glci's message
there. Click jobs to run only those, with the jobs they need.

## Runner variables

A GitLab runner can give every job variables and files that are not in the project, for example
a CA file and `SSL_CERT_FILE` that points to it. Give them to local pipelines in **Settings** →
**Local pipelines** → **Runner variables**. Every local pipeline gets them, in every repo. A
variable in the run form wins over one with the same key here.

A **File** variable holds the path of a file with the content. The file is in `/jugglr-files`
in the job. Give a path, such as `/etc/ssl/certs/ca.pem`, to put the file there too, as a runner
that mounts it. A file with a path needs no key.

jugglr keeps the variables in `runner.toml` next to `config.toml`, and the files in
`~/.local/state/jugglr/ci-files/`. glci takes only plain values on the command line, so jugglr
points glci's runner at a template that mounts that directory in each job container:
`[runner] config_template_file` in `~/.glci/config.toml`. If that file already has a
`[runner]` template of your own, jugglr leaves it and tells you which volume to add to it.

## The pipelines

The Pipelines tab lists the pipelines that ran in the repo, newest first: status, kind, branch,
commit, age and duration. The workspace row in the sidebar shows the status of the latest one.
Click a pipeline to open it in a tab: its stages and jobs, as in GitLab. Click a job to read its
log; a running job's log grows as it runs.

- **Show needs** draws a line from each job to the jobs that `needs:` it. Point at a job, or
  open its log, to light up every job it waits for and every job that waits for it. The choice
  is kept in the browser.
- **Stop** stops the pipeline, or one running job.
- **Retry failed** runs the failed jobs again in a new pipeline, with the artifacts of this one.
  **Retry** on a job runs only that job again.
- **Run again** opens the form with the same kind of pipeline.
- **Artifacts** lists the files a job kept, with a link to download them as a zip.
- **Ask Claude** on a failed job puts the failure in the reply box of the workspace's agent, or
  starts a new agent with it.

glci's daemon runs the pipelines, so they go on when you close the page or stop the hub. glci
keeps the history, logs and artifacts in `~/.glci/projects/`. To delete one finished pipeline
with its logs and artifacts, point at it in the list and click the trash can. glci has no command
for that, so jugglr removes the pipeline's directory there. **Clean up** deletes all pipelines
of the repo, when none runs. Both ask first.
