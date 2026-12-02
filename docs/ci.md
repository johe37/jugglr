# Local pipelines

Run a repo's GitLab CI pipeline on your machine before you push, in the web app and the
desktop app. jugglr uses [glci](https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci): it reads
`.gitlab-ci.yml` and runs each job in the official GitLab Runner, in Docker or Podman.

## Setup

Install glci on the machine the hub runs on:

```sh
mkdir -p ~/.local/bin
curl -fsSL https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci/-/raw/main/install.sh \
  | GLCI_INSTALL_DIR="$HOME/.local/bin" bash
```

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
  are not saved.
- **Include uncommitted changes** (on by default) runs the working tree as it is. Off runs the
  last commit.
- **Run manual jobs** starts the `when: manual` jobs too. **Simulate** echoes the commands
  instead of running them.

Below the form, the jobs that the pipeline would have show by stage. They change as you change
the form. A pipeline that the workflow rules reject, or an invalid config, shows glci's message
there. Click jobs to run only those, with the jobs they need.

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
