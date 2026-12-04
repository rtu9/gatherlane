terraform {
  required_version = ">= 1.7.0"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "4.81.0"
    }
  }
}

provider "azurerm" {
  features {}
}

resource "azurerm_container_app" "gatherlane" {
  name                         = var.app_name
  resource_group_name          = var.resource_group_name
  container_app_environment_id = var.container_app_environment_id
  revision_mode                = "Single"

  lifecycle {
    precondition {
      condition = !var.public_ingress || (
        startswith(lookup(var.settings, "BETTER_AUTH_SERVER_ORIGIN", ""), "https://") &&
        length(lookup(var.settings, "BETTER_AUTH_SIGN_IN_PATH", "")) > 0 &&
        alltrue([for key in ["PRIVATE_S3_ENDPOINT", "PRIVATE_S3_REGION", "PRIVATE_S3_BUCKET"] :
          length(lookup(var.settings, key, "")) > 0
        ]) &&
        alltrue([for key in ["DATABASE_URL", "PRIVATE_S3_ACCESS_KEY_ID", "PRIVATE_S3_SECRET_ACCESS_KEY"] :
          contains(keys(var.key_vault_bindings), key)
        ]) &&
        var.scanner_image != null
      )
      error_message = "External ingress requires Better Auth, PostgreSQL, private file storage and a scanner."
    }
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [var.identity_id]
  }

  registry {
    server   = var.registry_server
    identity = var.identity_id
  }

  dynamic "secret" {
    for_each = var.key_vault_bindings
    content {
      name                = replace(lower(secret.key), "_", "-")
      identity            = var.identity_id
      key_vault_secret_id = secret.value
    }
  }

  ingress {
    external_enabled           = var.public_ingress
    target_port                = 3000
    transport                  = "http"
    allow_insecure_connections = false
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = 0
    max_replicas = var.max_replicas

    http_scale_rule {
      name                = "intake-http"
      concurrent_requests = var.concurrent_requests
    }

    dynamic "volume" {
      for_each = var.scanner_image == null ? [] : [var.scanner_image]
      content {
        name         = "scanner-socket"
        storage_type = "EmptyDir"
      }
    }

    container {
      name   = "intake"
      image  = var.app_image
      cpu    = 0.5
      memory = "1Gi"

      startup_probe {
        transport = "TCP"
        port      = 3000
      }

      dynamic "env" {
        for_each = merge(var.settings, {
          NODE_ENV = "production"
        })
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.key_vault_bindings
        content {
          name        = env.key
          secret_name = replace(lower(env.key), "_", "-")
        }
      }

      dynamic "env" {
        for_each = var.scanner_image == null ? [] : [var.scanner_image]
        content {
          name  = "CLAMAV_SOCKET_PATH"
          value = "/run/gatherlane-clamav/clamd.sock"
        }
      }

      dynamic "volume_mounts" {
        for_each = var.scanner_image == null ? [] : [var.scanner_image]
        content {
          name = "scanner-socket"
          path = "/run/gatherlane-clamav"
        }
      }
    }

    dynamic "container" {
      for_each = var.scanner_image == null ? [] : [var.scanner_image]
      content {
        name   = "clamav"
        image  = container.value
        cpu    = 1
        memory = "2Gi"
        volume_mounts {
          name = "scanner-socket"
          path = "/run/gatherlane-clamav"
        }
      }
    }
  }
}
