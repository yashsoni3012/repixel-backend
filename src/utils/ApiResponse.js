class ApiResponse {
  constructor(statusCode, message, data = null) {
    this.success = statusCode >= 200 && statusCode < 300;
    this.message = message;
    this.data = data;
  }

  static send(res, statusCode, message, data = null) {
    return res.status(statusCode).json({
      success: true,
      message,
      data,
    });
  }

  static ok(res, message = 'Operation completed successfully', data = null) {
    return ApiResponse.send(res, 200, message, data);
  }

  static created(res, message = 'Resource created successfully', data = null) {
    return ApiResponse.send(res, 201, message, data);
  }
}

export default ApiResponse;
