// API client for interacting with the backend
const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:8000';

class ApiClient {
  private baseUrl: string;
  private userInfoCache: any = null;
  private cacheTimestamp: number | null = null;
  private readonly CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || API_BASE_URL;
  }

  private async request(endpoint: string, options: RequestInit = {}) {
    const startTime = Date.now();
    const url = `${this.baseUrl}${endpoint}`;

    const config: RequestInit = {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
    };

    // Add auth token if available
    const token = localStorage.getItem('auth-token');
    if (token) {
      (config.headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
    }

    try {
      const response = await fetch(url, config);
      const duration = Date.now() - startTime;

      // Log slow requests for debugging
      if (duration > 5000) { // More than 5 seconds
        console.warn(`Slow API request: ${endpoint} took ${duration}ms`);
      }

      if (!response.ok) {
        // If we get a 401, it means the token might be expired or invalid
        // We'll let the calling function handle this appropriately
        if (response.status === 401) {
          // Don't automatically remove the token here - let the caller decide
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
        }

        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
      }

      // For GET requests or requests that may not return JSON, handle appropriately
      const contentType = response.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        return response.json();
      } else {
        // For responses without JSON content, return text or empty object
        return response.text().then(text => text ? JSON.parse(text) : {});
      }
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`API request failed: ${endpoint} after ${duration}ms`, error);

      // Check if this is a network error (failed to fetch)
      if (error instanceof TypeError && error.message.includes('fetch')) {
        // Network error - backend server might not be running
        console.error('Network error: Backend server may not be running. Please start the backend server.');

        // Show a user-friendly message about the server being unavailable
        if (typeof window !== 'undefined') {
          // Only redirect if in browser environment
          if (!window.location.pathname.includes('/server-error')) {
            // Redirect to a server error page or show notification
            // For now, we'll just throw a more descriptive error
            throw new Error('Server is not accessible. Please make sure the backend server is running.');
          }
        }
      }

      throw error;
    }
  }

  // Authentication methods
  async login(email: string, password: string) {
    return this.request('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  async register(email: string, password: string, name: string) {
    return this.request('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    });
  }

  async logout() {
    // Clear the stored token
    localStorage.removeItem('auth-token');
    // Clear the user info cache
    this.clearCache();
  }

  clearCache() {
    this.userInfoCache = null;
    this.cacheTimestamp = null;
  }

  async getUserInfo() {
    // Check if we have cached user info and it's still valid
    const now = Date.now();
    if (this.userInfoCache && this.cacheTimestamp &&
        (now - this.cacheTimestamp) < this.CACHE_DURATION) {
      return this.userInfoCache;
    }

    const userInfo = await this.request('/api/v1/auth/me');

    // Cache the user info
    this.userInfoCache = userInfo;
    this.cacheTimestamp = now;

    return userInfo;
  }

  // Task methods
  async getTasks() {
    return this.request('/api/v1/todos');
  }

  async getTaskById(id: string) {
    return this.request(`/api/v1/todos/${id}`);
  }

  async createTask(task: { title: string; description?: string; completed?: boolean }) {
    return this.request('/api/v1/todos', {
      method: 'POST',
      body: JSON.stringify(task),
    });
  }

  async updateTask(id: string, task: { title?: string; description?: string; completed?: boolean }) {
    return this.request(`/api/v1/todos/${id}`, {
      method: 'PUT',
      body: JSON.stringify(task),
    });
  }

  async deleteTask(id: string) {
    return this.request(`/api/v1/todos/${id}`, {
      method: 'DELETE',
    });
  }
}

// Check if the server is accessible, otherwise use mock API
class SmartApiClient {
  private client: any = null;
  private isInitialized = false;
  private pendingOperations: Array<() => Promise<any>> = [];
  private initializationPromise: Promise<void> | null = null;

  constructor() {
    // Start initialization immediately
    this.initializationPromise = this.initialize();
  }

  private async initialize() {
    try {
      // Test if the server is accessible
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000); // 3 second timeout

      const response = await fetch(`${API_BASE_URL}/health`, {
        method: 'GET',
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        console.log('Using real API client - server is accessible');
        this.client = new ApiClient();
      } else {
        console.log('Using mock API client - server returned non-OK status');
        const { mockApiClient } = await import('./mock-api');
        this.client = mockApiClient;
      }
    } catch (error) {
      console.warn('Server is not accessible, will use mock API:', error);
      const { mockApiClient } = await import('./mock-api');
      this.client = mockApiClient;
    } finally {
      this.isInitialized = true;
      // Execute any pending operations
      const promises = this.pendingOperations.map(op => op());
      this.pendingOperations = [];
      // Wait for all pending operations to complete
      await Promise.all(promises);
    }
  }

  private async executeOrQueue<T>(operation: () => Promise<T>): Promise<T> {
    if (this.isInitialized) {
      return operation();
    }

    // If not initialized, queue the operation
    return new Promise((resolve, reject) => {
      const wrappedOperation = async () => {
        try {
          const result = await operation();
          resolve(result);
          return result;
        } catch (error) {
          reject(error);
          throw error;
        }
      };

      this.pendingOperations.push(wrappedOperation);
    });
  }

  // Proxy all API methods to the underlying client
  async request(endpoint: string, options: RequestInit = {}): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.request(endpoint, options);
      }
      throw new Error('API client not initialized');
    });
  }

  async login(email: string, password: string): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.login(email, password);
      }
      throw new Error('API client not initialized');
    });
  }

  async register(email: string, password: string, name: string): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.register(email, password, name);
      }
      throw new Error('API client not initialized');
    });
  }

  async logout(): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.logout();
      }
      throw new Error('API client not initialized');
    });
  }

  clearCache(): void {
    if (this.client) {
      this.client.clearCache();
    }
  }

  async getUserInfo(): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.getUserInfo();
      }
      throw new Error('API client not initialized');
    });
  }

  async getTasks(): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.getTasks();
      }
      throw new Error('API client not initialized');
    });
  }

  async getTaskById(id: string): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.getTaskById(id);
      }
      throw new Error('API client not initialized');
    });
  }

  async createTask(task: { title: string; description?: string; completed?: boolean }): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.createTask(task);
      }
      throw new Error('API client not initialized');
    });
  }

  async updateTask(id: string, task: { title?: string; description?: string; completed?: boolean }): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.updateTask(id, task);
      }
      throw new Error('API client not initialized');
    });
  }

  async deleteTask(id: string): Promise<any> {
    return this.executeOrQueue(() => {
      if (this.client) {
        return this.client.deleteTask(id);
      }
      throw new Error('API client not initialized');
    });
  }
}

export const apiClient = new SmartApiClient();