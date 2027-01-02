# Security

AiSyncing handles sensitive configuration and agent context. The default
backup allow lists exclude known credential files and chat histories; settings
or notes can still contain sensitive information. Keep secret scanning enabled,
inspect your configuration and own the private backup repository. The CLI
refuses unverified or public GitHub backup destinations.

## Reporting vulnerabilities

If private vulnerability reporting is enabled, use
[GitHub Security advisories](https://github.com/DiegoSalazar/AiSyncing/security/advisories/new).
If it is unavailable, open a minimal issue requesting a private reporting
channel, without exploit details or sensitive data.

Provide the affected version, operating system, a synthetic reproduction,
impact and a proposed mitigation if available. Avoid attaching real memory,
configuration, tokens, login credentials or private backup paths.

For the current protection and limitations, see the
[safety checks](docs/usage.md#safety-checks) and [architecture](core/ARCHITECTURE.md).
