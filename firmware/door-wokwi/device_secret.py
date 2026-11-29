# Gives the simulated door a key that survives between runs. A simulator may
# start with empty flash each time, which would mean pairing on every run.
# Made once, kept in .device-secret (git-ignored); each other local build (the
# S3 test, s3-test) gets its own file, so the two simulations are two devices.
import os
import secrets

Import("env")

name = ".device-secret" if env["PIOENV"] == "esp32" else ".device-secret-" + env["PIOENV"]
path = os.path.join(env["PROJECT_DIR"], name)
if not os.path.exists(path):
    with open(path, "w") as f:
        f.write(secrets.token_hex(24))
with open(path) as f:
    secret = f.read().strip()

env.Append(CPPDEFINES=[("BUILD_SECRET", env.StringifyMacro(secret))])
