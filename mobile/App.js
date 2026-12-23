// mobile/App.js
// v2.7.0 — M7 debtors replica (M6 + M7 locked).
//          - v2.7.0: DebtorsScreen v3.0.1 (offline-first, useFocusEffect refetch).
//          - v2.6.1: Phase 1 inventory lock (see below).
//          - v2.6.0: Registers AddStock, Restock, AdjustStock modal screens.
//          - v2.5.0: Fixes React Navigation Fragment crash.
//          - v2.4.0: Adds GoogleOnboarding screen.
//          - v2.3.0: Adds Partner Screens.
//          - Phase 1 locked files:
//            InventoryScreen v3.0.1, AddEditInventoryScreen v3.0.2,
//            AddStockScreen v3.0.1, RestockScreen v3.0.1, AdjustStockScreen v3.0.1.
//          - Required inventory routes (all must stay registered):
//            AddEditInventory, AddStock, Restock, AdjustStock — all presentation: 'modal'.
//          - Do not remove any of the 4 inventory routes — InventoryScreen v3.0.1 navigates to all 4.

import React, { useEffect, useRef } from 'react';
import { NavigationContainer, DefaultTheme, DarkTheme, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import * as Notifications from 'expo-notifications';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { OfflineProvider } from './src/context/OfflineContext';
import { ThemeProvider, useTheme } from './src/context/ThemeContext';
import { NotificationProvider } from './src/context/NotificationContext';
import WelcomeScreen from './src/screens/WelcomeScreen';
import LoginScreen from './src/screens/LoginScreen';
import RegisterScreen from './src/screens/RegisterScreen';
import { VerifyEmailScreen } from './src/screens/VerifyEmailScreen';
import { ForgotPasswordScreen } from './src/screens/ForgotPasswordScreen';
import HomeScreen from './src/screens/HomeScreen';
import { RecordSaleScreen } from './src/screens/RecordSaleScreen';
import { SalesHistoryScreen } from './src/screens/SalesHistoryScreen';
import { InventoryScreen } from './src/screens/InventoryScreen';
import { DebtorsScreen } from './src/screens/DebtorsScreen';
import { NotificationsScreen } from './src/screens/NotificationsScreen';
import { AddEditInventoryScreen } from './src/screens/AddEditInventoryScreen';
import { AddStockScreen } from './src/screens/AddStockScreen';
import { RestockScreen } from './src/screens/RestockScreen';
import { AdjustStockScreen } from './src/screens/AdjustStockScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { TeamManagementScreen } from './src/screens/TeamManagementScreen';
import { ProfileScreen } from './src/screens/ProfileScreen';
import { ExpensesScreen } from './src/screens/ExpensesScreen';
import { PurchasesScreen } from './src/screens/PurchasesScreen';
import { PurchasesHistoryScreen } from './src/screens/PurchasesHistoryScreen';
import { CreditorsScreen } from './src/screens/CreditorsScreen';
import { AddCreditorScreen } from './src/screens/AddCreditorScreen';
import ReportsMenuScreen from './src/screens/ReportsMenuScreen';
import ReportDetailScreen from './src/screens/ReportDetailScreen';
import { PartnerDashboardScreen } from './src/screens/Partner/PartnerDashboardScreen';
import { ApplyPartnerScreen } from './src/screens/Partner/ApplyPartnerScreen';
import { GoogleOnboardingScreen } from './src/screens/GoogleOnboardingScreen';
import { ActivityIndicator, View } from 'react-native';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
const navigationRef = createNavigationContainerRef();

function MainTabs() {
  const { theme } = useTheme();
  const { user } = useAuth();
  const isCashier = user?.role === 'CASHIER';

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: theme.primary,
        tabBarInactiveTintColor: theme.textMuted,
        tabBarStyle: { backgroundColor: theme.cardBg, borderTopColor: theme.border },
        tabBarIcon: ({ focused, color, size }) => {
          let iconName;
          if (route.name === 'Home') iconName = focused ? 'home' : 'home-outline';
          else if (route.name === 'Sales') iconName = focused ? 'cart' : 'cart-outline';
          else if (route.name === 'History') iconName = focused ? 'receipt' : 'receipt-outline';
          else if (route.name === 'Inventory') iconName = focused ? 'cube' : 'cube-outline';
          else if (route.name === 'Debtors') iconName = focused ? 'people' : 'people-outline';
          return <Ionicons name={iconName} size={size} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Sales" component={RecordSaleScreen} options={{ title: 'Record Sale' }} />
      <Tab.Screen name="History" component={SalesHistoryScreen} options={{ title: 'History' }} />
      <Tab.Screen name="Inventory" component={InventoryScreen} />
      {!isCashier && (
        <Tab.Screen name="Debtors" component={DebtorsScreen} />
      )}
    </Tab.Navigator>
  );
}

function AppNavigator() {
  const { user, isLoading } = useAuth();
  const { isDark, theme } = useTheme();

  const notificationListener = useRef();
  const responseListener = useRef();

  useEffect(() => {
    notificationListener.current = Notifications.addNotificationReceivedListener(notification => {
      console.log('Notification received:', notification);
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data;
      console.log('Notification tapped, payload:', data);

      if (navigationRef.isReady()) {
        try {
          if (data?.screen === 'History') {
            navigationRef.navigate('Main', { screen: 'History' });
          } else if (data?.screen === 'Debtors') {
            navigationRef.navigate('Main', { screen: 'Debtors' });
          } else if (data?.screen === 'Inventory') {
            navigationRef.navigate('Main', { screen: 'Inventory' });
          } else if (data?.screen === 'Notifications') {
            navigationRef.navigate('Notifications');
          } else if (data?.screen === 'ReportDetail') {
            navigationRef.navigate('ReportDetail', {
              reportType: data.reportType,
              reportLabel: data.reportLabel,
              initialDate: data.date,
            });
          } else {
            navigationRef.navigate('Main', { screen: 'Home' });
          }
        } catch (err) {
          console.log('Navigation from notification failed:', err.message);
        }
      }
    });

    return () => {
      if (notificationListener.current) notificationListener.current.remove();
      if (responseListener.current) responseListener.current.remove();
    };
  }, []);

  if (isLoading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.background }}>
        <ActivityIndicator size="large" color={theme.primary} />
      </View>
    );
  }

  return (
    <NavigationContainer ref={navigationRef} theme={isDark ? DarkTheme : DefaultTheme}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!user ? (
          // Unauthenticated Stack
          <>
            <Stack.Screen name="Welcome" component={WelcomeScreen} />
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="Register" component={RegisterScreen} />
            <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
            <Stack.Screen name="GoogleOnboarding" component={GoogleOnboardingScreen} />
          </>
        ) : user.emailVerified === false ? (
          // Unverified User
          <Stack.Screen name="VerifyEmail" component={VerifyEmailScreen} />
        ) : (
          // Authenticated App
          <>
            <Stack.Screen name="Main" component={MainTabs} />
            <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ presentation: 'modal' }} />
            <Stack.Screen name="AddEditInventory" component={AddEditInventoryScreen} options={{ presentation: 'modal' }} />
            <Stack.Screen name="AddStock" component={AddStockScreen} options={{ presentation: 'modal' }} />
            <Stack.Screen name="Restock" component={RestockScreen} options={{ presentation: 'modal' }} />
            <Stack.Screen name="AdjustStock" component={AdjustStockScreen} options={{ presentation: 'modal' }} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
            <Stack.Screen name="TeamManagement" component={TeamManagementScreen} />
            <Stack.Screen name="Profile" component={ProfileScreen} />
            <Stack.Screen name="Expenses" component={ExpensesScreen} />
            <Stack.Screen name="Purchases" component={PurchasesScreen} />
            <Stack.Screen name="PurchasesHistory" component={PurchasesHistoryScreen} />
            <Stack.Screen name="Creditors" component={CreditorsScreen} />
            <Stack.Screen name="AddCreditor" component={AddCreditorScreen} options={{ presentation: 'modal' }} />

            <Stack.Screen name="PartnerDashboard" component={PartnerDashboardScreen} options={{ headerShown: true, title: 'Partner Dashboard' }} />
            <Stack.Screen name="ApplyPartner" component={ApplyPartnerScreen} options={{ headerShown: true, title: 'Partner Program' }} />

            <Stack.Screen name="ReportsMenu" component={ReportsMenuScreen} options={{ headerShown: true, title: 'Reports Hub' }} />
            <Stack.Screen name="ReportDetail" component={ReportDetailScreen} options={({ route }) => ({ headerShown: true, title: route.params?.reportLabel || 'Report' })} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <OfflineProvider>
          <AuthProvider>
            <NotificationProvider>
              <AppNavigator />
            </NotificationProvider>
          </AuthProvider>
        </OfflineProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}