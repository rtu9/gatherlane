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
