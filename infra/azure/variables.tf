variable "app_name" {
  type        = string
  description = "Name of the candidate Container App."
}

variable "resource_group_name" {
  type        = string
  description = "Existing target resource group."
}

variable "container_app_environment_id" {
  type        = string
  description = "Existing Azure Container Apps environment. Use an authorized isolated environment for acceptance."
}

variable "identity_id" {
  type        = string
  description = "Existing managed identity with AcrPull and access to the referenced Key Vault secrets only."
}

variable "registry_server" {
  type        = string
  description = "Hostname of the authorized private Azure Container Registry."
}

variable "app_image" {
  type        = string
  description = "Private digest-pinned image built with Gatherlane's production Dockerfile."
  validation {
    condition     = can(regex("@sha256:[a-f0-9]{64}$", var.app_image))
    error_message = "Pin the application image by digest."
  }
}

variable "scanner_image" {
  type        = string
  default     = null
  description = "Optional approved ClamAV image that creates the shared clamd.sock with application access."
  validation {
    condition     = var.scanner_image == null ? true : can(regex("@sha256:[a-f0-9]{64}$", var.scanner_image))
    error_message = "Pin the scanner image by digest."
  }
}

variable "public_ingress" {
  type        = bool
  default     = false
  description = "Enable external ingress only after reviewing the identity, data, provider and network gates."
}

variable "max_replicas" {
  type        = number
  default     = 2
  description = "Maximum replicas."
  validation {
    condition     = var.max_replicas >= 1 && var.max_replicas <= 20 && floor(var.max_replicas) == var.max_replicas
    error_message = "Choose 1–20 replicas."
  }
}

variable "concurrent_requests" {
  type        = number
  default     = 10
  description = "HTTP concurrency target for scale-out."
  validation {
    condition     = var.concurrent_requests >= 1 && var.concurrent_requests <= 100 && floor(var.concurrent_requests) == var.concurrent_requests
    error_message = "Choose a concurrency target from 1–100."
  }
}

variable "settings" {
  type        = map(string)
  default     = {}
  description = "Non-secret runtime settings."
  validation {
    condition = alltrue([for key in keys(var.settings) : contains([
      "BETTER_AUTH_SERVER_ORIGIN", "BETTER_AUTH_SIGN_IN_PATH", "PRIVATE_S3_ENDPOINT", "PRIVATE_S3_REGION",
      "PRIVATE_S3_BUCKET", "NOTIFICATION_DELIVERY_ENABLED", "NOTIFICATION_FROM"
    ], key)])
    error_message = "Only non-secret settings are allowed. Use Key Vault references for credentials."
  }
  validation {
    condition = !contains(keys(var.settings), "BETTER_AUTH_SIGN_IN_PATH") || (
      can(regex("^/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*/?$", lookup(var.settings, "BETTER_AUTH_SIGN_IN_PATH", ""))) &&
      !contains(["/api/workspace/sign-in", "/api/workspace/sign-in/"], lookup(var.settings, "BETTER_AUTH_SIGN_IN_PATH", ""))
    )
    error_message = "Use a same-origin Better Auth sign-in path."
  }
}

variable "key_vault_bindings" {
  type        = map(string)
  default     = {}
  description = "Runtime environment names mapped to Key Vault secret references. Never pass secret values."
  validation {
    condition = alltrue([for key, value in var.key_vault_bindings :
      contains([
        "DATABASE_URL", "PRIVATE_S3_ACCESS_KEY_ID", "PRIVATE_S3_SECRET_ACCESS_KEY",
        "PRIVATE_S3_SESSION_TOKEN", "RESEND_API_KEY"
      ], key) && can(regex("^https://[a-zA-Z0-9-]+\\.vault\\.azure\\.net/secrets/[A-Za-z0-9-]+(/[a-f0-9]{32})?$", value))
    ])
    error_message = "Use supported environment names mapped to HTTPS Azure Key Vault secret references."
  }
}
