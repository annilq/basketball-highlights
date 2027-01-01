module "stack" {
  source = "../../../stacks/edge"

  cloudflare_account_id = var.cloudflare_account_id
  cloudflare_zone_id    = var.cloudflare_zone_id
  hostname              = var.hostname
  project_slug          = var.project_slug
  environment           = var.environment
}

output "worker_api_name" {
  value = module.stack.worker_api_name
}

output "worker_app_name" {
  value = module.stack.worker_app_name
}
