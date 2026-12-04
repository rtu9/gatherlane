mock_provider "azurerm" {}

variables {
  app_name                     = "gatherlane-fixture"
  resource_group_name          = "fixture-rg"
  container_app_environment_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/fixture-rg/providers/Microsoft.App/managedEnvironments/fixture"
  identity_id                  = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/fixture-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/fixture"
  registry_server              = "fixture.azurecr.io"
  app_image                    = "fixture.azurecr.io/gatherlane@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

run "private_candidate_scales_to_zero" {
  command = plan
  assert {
    condition     = azurerm_container_app.gatherlane.template[0].min_replicas == 0
    error_message = "The intake candidate may scale to zero while idle."
  }
  assert {
    condition     = azurerm_container_app.gatherlane.ingress[0].external_enabled == false
    error_message = "The unconfigured candidate must keep private ingress."
  }
}

run "public_ingress_requires_security_configuration" {
  command = plan
  variables {
    public_ingress = true
  }
  expect_failures = [azurerm_container_app.gatherlane]
}

run "public_ingress_with_configured_identity_and_storage" {
  command = plan
  variables {
    public_ingress = true
    scanner_image  = "fixture.azurecr.io/clamav@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    settings = {
      BETTER_AUTH_SERVER_ORIGIN = "https://identity.example.test"
      BETTER_AUTH_SIGN_IN_PATH  = "/identity/sign-in"
      PRIVATE_S3_ENDPOINT       = "https://storage.example.test"
      PRIVATE_S3_BUCKET         = "fixture-private"
      PRIVATE_S3_REGION         = "fixture-region"
    }
    key_vault_bindings = {
      DATABASE_URL                 = "https://fixture.vault.azure.net/secrets/database"
      PRIVATE_S3_ACCESS_KEY_ID     = "https://fixture.vault.azure.net/secrets/access"
      PRIVATE_S3_SECRET_ACCESS_KEY = "https://fixture.vault.azure.net/secrets/secret"
    }
  }
  assert {
    condition     = azurerm_container_app.gatherlane.ingress[0].external_enabled
    error_message = "The fixture configures the required identity and private storage boundaries."
  }
}
