// URL base da API no fork CloudFront.
// O navegador chama /api/... na mesma origem da distribution; o behavior
// /api/* encaminha essas chamadas para a API implantada no projeto original.
window.CUBE_API_BASE_URL = window.location.origin;
