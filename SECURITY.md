# Security Policy

Please do not disclose security vulnerabilities in public issues. Use the repository host's private security advisory / contact the maintainers directly.

Include reproduction steps, affected endpoint, and impact. Do not include live secrets. We aim to acknowledge reports within a few days.

Hardening notes:
- Set strong `ADMIN_TOKEN` and `IP_HASH_SALT` secrets; never commit them.
- Keep `ADMIN_TOKEN` out of front-end code and URLs.
- Review moderation queue regularly; pre-moderation is the primary defense.
