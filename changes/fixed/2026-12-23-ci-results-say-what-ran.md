An Agent waiting for CI is no longer told that everything passed when CI never started. If a merge
conflict keeps GitHub from starting a pull request's workflows, the Agent hears about the conflict,
and every CI result now names the workflows and checks it covers. A workflow run that a newer one
replaced no longer counts as a failure.
