"""Dataset domain package.

Modules:
- ``datasets``: dataset CRUD, class config, list/status/split info, batch ops
- ``items``: item serialization, list queries, file resolution, locate, dimensions
- ``locking``: lock predicates, shared status constants and actor/session normalization
- ``leases``: lock/conflict checks, claim/claim-next/release operations
- ``mutations``: submit, review, rollback, history and conflict payloads
"""
