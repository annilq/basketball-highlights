# Worker names for wrangler deploy
output "worker_api_name" {
  value       = module.worker_api.name
  description = "API worker name for wrangler deploy"
}

output "worker_app_name" {
  value       = module.worker_app.name
  description = "App worker name for wrangler deploy"
}

output "hostname" {
  value       = var.hostname != "" ? var.hostname : null
  description = "Configured hostname (null if using workers.dev)"
}
